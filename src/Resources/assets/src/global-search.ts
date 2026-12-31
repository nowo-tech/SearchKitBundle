import { CLOSING_ATTR, closeWithEffect, finishClosing } from './motion';
import { appendHighlighted, isMac } from './highlight';
import { compileExemptPatterns, isMinLengthExempt } from './min-length';
import { createBundleLogger, isQuiet } from './logger';
import { completeFilter, parseFilterTokens, pendingFilter, removeFilterToken } from './filters';
import type { PendingFilter } from './filters';
import { readRecent, readRecentRefs, rememberRecent, rememberRecentRef, writeRecent, writeRecentRefs } from './recent';
import { sanitizeSvg } from './svg';
import { isSafeUrl } from './url';
import type { SearchConfig, SearchGroup, SearchItem, SearchOptions, SearchState } from './types';

/** Group keys rendered from the config (not from the endpoint): their rows use the kind `<template>` icons. */
const LOCAL_GROUPS = new Set(['recent', 'actions', 'filter-values']);

const log = createBundleLogger('search-kit');
// The one warning of this module (the actions could not be loaded) is for the host's developer: on without a debug
// switch, silent on a page that asked for a quiet console.
log.setDebug(true);

/** Detail of the cancelable `nowo-search:navigate` event (cancel it to navigate yourself, e.g. with Turbo). */
export interface NavigateDetail {
  url: string;
  newTab: boolean;
}

/**
 * The header search box on one root (`@NowoSearchKitBundle/search.html.twig`).
 *
 * A magnifier that stretches into a field (toggle, Ctrl/⌘ K, "/" outside fields) with the results in a dropdown
 * under it. Debounced, aborted fetches to the endpoint; grouped rows navigated with the arrow keys (ARIA combobox +
 * listbox); Enter opens, Ctrl/⌘ Enter opens a new tab; Esc or a click outside folds it back. With a short query it
 * lists the viewer's recent picks and the quick actions. The dropdown stylesheet is injected on first hover / focus.
 *
 * 1.8.0: a query starting with `actionPrefix` lists actions only; typed filters of `filters.keys` show as chips (click
 * to remove) and `key:` suggests visible values; "See all results" ends the list when the results page is on; with
 * `recent.revalidateUrl` the recents are stored as references (URL + kind) and re-checked by the server every time the
 * box opens (nothing is shown until the server answered).
 *
 * 1.14.0: with `actionsUrl` (lazy mode) the actions of the empty query are not in the configuration: one request per
 * page, on the first hover / focus / open, brings them. The box never waits for it, and a failure is asked again the
 * next time it opens.
 *
 * Events on the root: `nowo-search:state` (`{state}`: idle / open / loading — hook a morphing icon on it) and the
 * cancelable `nowo-search:navigate` (`{url, newTab}`).
 */
export class GlobalSearch {
  private readonly toggle: HTMLButtonElement;
  private readonly field: HTMLElement;
  private readonly input: HTMLInputElement;
  private readonly popover: HTMLElement;
  private readonly results: HTMLElement;
  private readonly status: HTMLElement;
  private readonly scope: HTMLElement | null;
  private readonly idPrefix: string;
  private readonly exemptPatterns: RegExp[];
  private scopeId: string;
  private timer: number | undefined;
  private request: AbortController | null = null;
  private active = -1;
  private stylesLoaded = false;
  private chips: HTMLElement | null = null;
  private pending: PendingFilter | null = null;
  /** Revalidated recents of the current opening (null: not answered yet). */
  private recentRows: SearchItem[] | null = null;
  private recentRequest: AbortController | null = null;
  /** Lazy actions (`actionsUrl`): the rows, null until the server answered. */
  private actionRows: SearchItem[] | null = null;
  private actionsRequest: AbortController | null = null;
  /** Page and scope of the last request: another one is made only when they change, or to retry a failure. */
  private actionsKey: string | null = null;
  private actionsFailed = false;
  /** The list on screen is the idle one (recents and actions), not results. */
  private idleShown = false;
  /** "Loading" was announced for the idle list: announce the outcome too. */
  private announceIdle = false;
  private readonly listeners: Array<[EventTarget, string, EventListener]> = [];

  /**
   * @param root Element rendered by the header partial (carries `data-nowo-search-config`)
   * @param config Parsed configuration
   * @param options JavaScript-only options (lazy dropdown styles)
   */
  constructor(
    private readonly root: HTMLElement,
    private readonly config: SearchConfig,
    private readonly searchOptions: SearchOptions = {},
  ) {
    this.exemptPatterns = compileExemptPatterns(config.minLengthExemptPatterns);
    this.toggle = this.part<HTMLButtonElement>('toggle');
    this.field = this.part('field');
    this.input = this.part<HTMLInputElement>('input');
    this.popover = this.part('popover');
    this.results = this.part('results');
    this.status = this.part('status');
    this.scope = root.querySelector<HTMLElement>('[data-part="scope"]');
    this.idPrefix = root.id !== '' ? root.id : 'nowo-search';
    this.scopeId = config.scope?.id ?? '';
  }

  /** Whether the field is stretched open. */
  get isOpen(): boolean {
    return this.root.classList.contains('is-open');
  }

  /** Wires the listeners and the platform key hints. */
  start(): void {
    this.listen(document, 'keydown', (event) => this.globalKey(event as KeyboardEvent));
    this.listen(document, 'pointerdown', (event) => this.outside(event));
    this.listen(this.root, 'pointerenter', () => this.preload());
    this.listen(this.root, 'focusin', () => this.preload());
    this.listen(this.toggle, 'click', () => (this.isOpen ? this.close() : this.open()));
    this.listen(this.input, 'input', () => {
      this.renderChips();
      this.debounce();
    });
    this.listen(this.input, 'keydown', (event) => this.keydown(event as KeyboardEvent));
    this.listen(this.results, 'click', (event) => this.choose(event as MouseEvent));
    this.listen(this.results, 'mousemove', (event) => this.hover(event));
    const remove = this.root.querySelector('[data-part="scope-remove"]');
    if (remove) {
      this.listen(remove, 'click', () => this.removeScope());
    }
    if (isMac()) {
      this.root.querySelectorAll('[data-part="shortcut"]').forEach((el) => (el.textContent = '⌘ K'));
      this.root.querySelectorAll('[data-part="mod-key"]').forEach((el) => (el.textContent = '⌘'));
    }
    if (this.config.filters) {
      this.chips = document.createElement('span');
      this.chips.className = 'nowo-search__chips';
      this.chips.dataset.part = 'chips';
      this.input.before(this.chips);
      this.listen(this.chips, 'click', (event) => this.removeChip(event));
    }
    // Announce the initial state once, so hosts can sync a custom toggle icon (the markup already says idle).
    this.setState(this.isOpen ? 'open' : 'idle');
  }

  /** Removes every listener and aborts a pending request. */
  destroy(): void {
    this.cancel();
    this.recentRequest?.abort();
    this.recentRequest = null;
    this.actionsRequest?.abort();
    this.actionsRequest = null;
    this.listeners.forEach(([target, type, listener]) => target.removeEventListener(type, listener));
    this.listeners.length = 0;
  }

  /** Stretches the field, focuses it and shows recents / actions (or the results of the current text). */
  open(): void {
    this.preload();
    if (!this.isOpen) {
      this.loadActions(true);
      this.root.classList.add('is-open');
      this.toggle.setAttribute('aria-expanded', 'true');
      this.setState('open');
      this.setFieldTabbable(true);
      this.revalidateRecent();
      this.refresh();
    }
    this.input.focus();
    this.input.select();
  }

  /**
   * Folds back to the magnifier.
   *
   * @param restoreFocus Move the focus back to the toggle (false when the user clicked elsewhere)
   */
  close(restoreFocus = true): void {
    if (!this.isOpen) {
      return;
    }
    this.cancel();
    this.root.classList.remove('is-open');
    this.toggle.setAttribute('aria-expanded', 'false');
    this.setState('idle');
    this.setFieldTabbable(false);
    this.fadeOutPopover();
    this.input.setAttribute('aria-expanded', 'false');
    if (restoreFocus) {
      this.toggle.focus();
    }
  }

  /** Drops the scope chip: the next searches cover everything. */
  removeScope(): void {
    this.scopeId = '';
    if (this.scope) {
      this.scope.hidden = true;
    }
    this.input.focus();
    this.loadActions();
    this.refresh();
  }

  /** What the box needs before it opens: the dropdown stylesheet and, in lazy mode, the actions (once each). */
  preload(): void {
    this.loadActions();
    this.loadStyles();
  }

  /** Injects the lazy dropdown stylesheet once. */
  private loadStyles(): void {
    if (this.stylesLoaded) {
      return;
    }
    this.stylesLoaded = true;
    if (this.searchOptions.loadPopoverStyles) {
      void Promise.resolve()
        .then(() => this.searchOptions.loadPopoverStyles?.())
        .catch(() => undefined);
      return;
    }
    const href = this.config.popoverCss;
    if (href && !document.querySelector(`link[data-nowo-search-popover]`)) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = href;
      link.dataset.nowoSearchPopover = '';
      document.head.append(link);
    }
  }

  /**
   * Re-renders for the current text: value suggestions while a `key:` filter is being typed (when the server has
   * some), recents + actions when short and not exempt, otherwise fetch.
   */
  refresh(): void {
    window.clearTimeout(this.timer);
    const filters = this.config.filters;
    this.pending = filters ? pendingFilter(this.input.value, filters.keys) : null;
    if (this.pending !== null && filters) {
      void this.fetchFilterValues(this.pending, filters.valuesUrl);
      return;
    }
    this.searchText();
  }

  /** Whether a text is too short to search: the box lists recents and actions for it. */
  private isIdleQuery(query: string): boolean {
    const prefix = this.config.actionPrefix ?? '';
    const actionsOnly = prefix !== '' && query.startsWith(prefix);
    const hasFilters = this.config.filters ? parseFilterTokens(query, this.config.filters.keys).length > 0 : false;
    return !actionsOnly && !hasFilters && query.length < this.config.minLength && !isMinLengthExempt(query, this.exemptPatterns);
  }

  /** The normal path of refresh(): idle list or results. */
  private searchText(): void {
    const query = this.input.value.trim();
    if (this.isIdleQuery(query)) {
      this.cancel();
      this.renderIdle(query);
      return;
    }
    void this.fetchResults(query);
  }

  /** Ctrl/⌘ K anywhere, "/" when the focus is not in a field. */
  private globalKey(event: KeyboardEvent): void {
    if (!this.config.shortcuts || event.defaultPrevented) {
      return;
    }
    const shortcut = (event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'k';
    const target = event.target as HTMLElement | null;
    const typing = target !== null && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
    const slash = event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey && !typing;
    if (shortcut || slash) {
      event.preventDefault();
      this.open();
    }
  }

  private outside(event: Event): void {
    const target = event.target as Node | null;
    // The root itself is only hit through its phone backdrop (::before); its children are the box and the dropdown.
    if (this.isOpen && (target === this.root || !this.root.contains(target))) {
      this.close(false);
    }
  }

  private debounce(): void {
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.refresh(), this.config.debounceMs);
  }

  private keydown(event: KeyboardEvent): void {
    const options = this.options();
    if (event.key === 'Escape') {
      event.preventDefault();
      this.close();
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (options.length > 0) {
        const step = event.key === 'ArrowDown' ? 1 : -1;
        this.highlight((this.active + step + options.length) % options.length);
      }
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      const option = options[this.active] ?? options[0];
      if (option) {
        this.go(option, event.ctrlKey || event.metaKey);
      }
      return;
    }
    if (event.key === 'Backspace' && this.input.value === '' && this.scopeId !== '') {
      event.preventDefault();
      this.removeScope();
    }
  }

  private choose(event: MouseEvent): void {
    const target = event.target as Element | null;
    if (target?.closest('[data-nowo-search-clear-recent]')) {
      event.preventDefault();
      writeRecent(this.config.recent.storageKey, [], this.config.recent.max);
      this.recentRows = [];
      this.refresh();
      this.input.focus();
      return;
    }
    const option = target?.closest<HTMLAnchorElement>('[role="option"]');
    if (option) {
      event.preventDefault();
      this.go(option, event.ctrlKey || event.metaKey);
    }
  }

  private hover(event: Event): void {
    const option = (event.target as Element | null)?.closest<HTMLElement>('[role="option"]');
    const index = option ? this.options().indexOf(option) : -1;
    if (index !== -1 && index !== this.active) {
      this.highlight(index, false);
    }
  }

  private async fetchResults(query: string): Promise<void> {
    this.cancel();
    const request = new AbortController();
    this.request = request;
    this.setLoading(true);
    const url = new URL(this.config.url, window.location.origin);
    url.searchParams.set('q', query);
    if (this.scopeId !== '') {
      url.searchParams.set('scope', this.scopeId);
    }
    if (this.config.actionPrefix) {
      url.searchParams.set('from', window.location.pathname);
    }
    try {
      const response = await fetch(url.toString(), {
        headers: { Accept: 'application/json' },
        credentials: 'same-origin',
        signal: request.signal,
      });
      if (response.status === 429) {
        this.renderMessage(this.config.labels.rateLimited);
        return;
      }
      if (!response.ok) {
        throw new Error(String(response.status));
      }
      const data = (await response.json()) as { groups?: SearchGroup[]; actionsOnly?: boolean };
      this.renderGroups(Array.isArray(data.groups) ? data.groups : [], query);
      if (data.actionsOnly === true && this.config.labels.actionsOnly) {
        this.status.textContent = this.config.labels.actionsOnly;
      }
    } catch (error) {
      if ((error as Error).name === 'AbortError') {
        return;
      }
      this.renderMessage(this.config.labels.error);
    } finally {
      if (this.request === request) {
        this.request = null;
        this.setLoading(false);
      }
    }
  }

  private cancel(): void {
    window.clearTimeout(this.timer);
    if (this.request) {
      this.request.abort();
      this.request = null;
      this.setLoading(false);
    }
  }

  private setLoading(loading: boolean): void {
    this.setState(loading ? 'loading' : this.isOpen ? 'open' : 'idle');
    this.results.setAttribute('aria-busy', loading || (this.idleShown && this.awaitsActions()) ? 'true' : 'false');
  }

  /** Sets `data-state` and announces it (every call is a real transition, plus the initial one after mount). */
  private setState(state: SearchState): void {
    this.root.dataset.state = state;
    this.root.dispatchEvent(new CustomEvent('nowo-search:state', { bubbles: true, detail: { state } }));
  }

  private setFieldTabbable(on: boolean): void {
    this.input.tabIndex = on ? 0 : -1;
    this.field.querySelectorAll<HTMLElement>('button').forEach((button) => (button.tabIndex = on ? 0 : -1));
  }

  private renderIdle(query: string): void {
    const groups: SearchGroup[] = [];
    const recent = this.idleRecent();
    if (recent.length > 0) {
      groups.push({ key: 'recent', label: this.config.labels.recent, total: recent.length, items: recent });
    }
    const waiting = this.awaitsActions();
    const actions = [...this.config.actions.filter((action) => isSafeUrl(action.url)), ...(waiting ? [] : (this.actionRows ?? []))];
    if (actions.length > 0) {
      groups.push({ key: 'actions', label: this.config.labels.actions, total: actions.length, items: actions });
    }
    this.renderList(groups, '');
    this.idleShown = true;
    this.status.textContent = query.length > 0 ? this.config.labels.minChars : '';
    if (this.config.actionsUrl) {
      this.results.setAttribute('aria-busy', waiting ? 'true' : 'false');
      this.announceIdleState(query, waiting);
    }
    this.syncPopover();
  }

  /**
   * Lazy mode, empty text only: "loading" when the box is open before its actions, then how many rows there are. A box
   * that already has them says nothing more than in eager mode.
   */
  private announceIdleState(query: string, waiting: boolean): void {
    if (query !== '' || !this.isOpen) {
      return;
    }
    if (waiting) {
      this.status.textContent = this.config.labels.loading;
      this.announceIdle = true;
      return;
    }
    const count = this.options().length;
    this.status.textContent = this.announceIdle && this.actionRows !== null && count > 0 ? this.config.labels.results.replace('__COUNT__', () => String(count)) : '';
    this.announceIdle = false;
  }

  /**
   * Whether the idle list still waits for its lazy actions. They also wait for the revalidated recents, which go above
   * them: rows shown first would move under the pointer.
   */
  private awaitsActions(): boolean {
    return this.actionsRequest !== null || (this.recentRequest !== null && (this.actionRows?.length ?? 0) > 0);
  }

  /**
   * Lazy mode: asks the server for the provider actions of this page and scope, once.
   *
   * @param retry Ask again after a failure (when the box opens; not on every hover)
   */
  private loadActions(retry = false): void {
    const actionsUrl = this.config.actionsUrl;
    const key = `${window.location.pathname}\n${this.scopeId}`;
    if (!actionsUrl || (key === this.actionsKey && !(retry && this.actionsFailed))) {
      return;
    }
    this.actionsRequest?.abort();
    const request = new AbortController();
    const stale = (this.actionRows?.length ?? 0) > 0;
    this.actionsRequest = request;
    this.actionsKey = key;
    this.actionsFailed = false;
    this.actionRows = null;
    if (stale && this.isOpen && this.idleShown) {
      this.renderIdle(this.input.value.trim());
    }
    // A navigation cancels the request: that failure is not worth a warning. Bound only while the request is pending,
    // so the page stays eligible for the back/forward cache.
    let leaving = false;
    const leave = (): void => {
      leaving = true;
    };
    window.addEventListener('pagehide', leave);
    window.addEventListener('beforeunload', leave);
    void this.fetchActions(actionsUrl, request.signal)
      .then(
        (rows) => ({ rows, error: null as unknown }),
        (error: unknown) => ({ rows: null, error }),
      )
      .then(({ rows, error }) => {
        window.removeEventListener('pagehide', leave);
        window.removeEventListener('beforeunload', leave);
        // Replaced by a newer request (scope, page) or stopped: this answer is stale.
        if (this.actionsRequest !== request) {
          return;
        }
        this.actionsRequest = null;
        this.actionRows = rows;
        this.actionsFailed = rows === null;
        if (rows === null && !leaving && !isQuiet()) {
          log.warn('The search actions could not be loaded; asked again when the box opens.', error instanceof Error ? error.message : '');
        }
        this.showActions();
      });
  }

  /** The rows of the actions endpoint; rejects on any answer that is not one. */
  private async fetchActions(actionsUrl: string, signal: AbortSignal): Promise<SearchItem[]> {
    const url = new URL(actionsUrl, window.location.origin);
    // The path only: a query string may hold data the server does not need.
    url.searchParams.set('from', window.location.pathname);
    if (this.scopeId !== '') {
      url.searchParams.set('scope', this.scopeId);
    }
    const response = await fetch(url.toString(), { headers: { Accept: 'application/json' }, credentials: 'same-origin', cache: 'no-store', signal });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const data = (await response.json()) as { actions?: Array<Partial<SearchItem> | null> } | null;
    if (!Array.isArray(data?.actions)) {
      throw new Error('unexpected answer');
    }
    const rows: SearchItem[] = [];
    for (const row of data.actions) {
      if (row && typeof row.title === 'string' && typeof row.url === 'string' && isSafeUrl(row.url)) {
        rows.push({
          title: row.title,
          subtitle: typeof row.subtitle === 'string' ? row.subtitle : '',
          url: row.url,
          kind: typeof row.kind === 'string' ? row.kind : 'action',
          shortcut: typeof row.shortcut === 'string' ? row.shortcut : undefined,
        });
      }
    }
    return rows;
  }

  /**
   * The lazy actions settled: adds them at the end of the idle list on screen. The rows already there keep their nodes,
   * so nothing moves under the pointer and the active option stays. A typed text wins: its results are never touched.
   */
  private showActions(): void {
    const query = this.input.value.trim();
    const typing = this.config.filters ? pendingFilter(this.input.value, this.config.filters.keys) !== null : false;
    if (!this.isOpen || !this.idleShown || this.request !== null || typing || !this.isIdleQuery(query) || this.awaitsActions()) {
      return;
    }
    const rows = this.actionRows ?? [];
    if (rows.length > 0) {
      const index = this.options().length;
      const section = this.results.querySelector<HTMLElement>('[data-group="actions"]');
      if (section) {
        section.append(...rows.map((row, i) => this.option(row, 'actions', '', index + i)));
      } else {
        this.results.append(this.groupSection({ key: 'actions', label: this.config.labels.actions, total: rows.length, items: rows }, '', index));
      }
      this.input.setAttribute('aria-expanded', 'true');
      if (this.active === -1) {
        this.highlight(0, false);
      }
    }
    this.results.setAttribute('aria-busy', 'false');
    this.announceIdleState(query, false);
    this.syncPopover();
  }

  /** The dropdown shows only while open and with something to show. */
  private syncPopover(): void {
    finishClosing(this.popover);
    this.popover.hidden = !this.isOpen || this.results.childElementCount === 0;
  }

  /** A visible dropdown fades before `hidden`; the phone backdrop (the root's ::before) fades with it. */
  private fadeOutPopover(): void {
    if (this.popover.hidden) {
      return;
    }
    this.root.setAttribute(CLOSING_ATTR, '');
    closeWithEffect(this.popover, () => {
      this.root.removeAttribute(CLOSING_ATTR);
      this.popover.hidden = true;
    });
  }

  private renderGroups(groups: SearchGroup[], query: string): void {
    if (groups.length === 0) {
      this.renderMessage(this.config.labels.empty.replace('__QUERY__', () => query));
      return;
    }
    this.renderList(groups, query);
    this.appendSeeAll(query);
    const count = groups.reduce((sum, group) => sum + group.items.filter((row) => isSafeUrl(row.url)).length, 0);
    this.status.textContent = this.config.labels.results.replace('__COUNT__', () => String(count));
    this.syncPopover();
  }

  private renderMessage(message: string): void {
    this.renderList([], '');
    const empty = document.createElement('p');
    empty.className = 'nowo-search__empty';
    empty.textContent = message;
    this.results.append(empty);
    this.status.textContent = message;
    this.syncPopover();
  }

  private renderList(groups: SearchGroup[], query: string): void {
    this.results.replaceChildren();
    this.idleShown = false;
    this.active = -1;
    let index = 0;
    for (const group of groups) {
      const section = this.groupSection(group, query, index);
      index += section.querySelectorAll('[role="option"]').length;
      this.results.append(section);
    }
    const hasOptions = index > 0;
    this.input.setAttribute('aria-expanded', hasOptions ? 'true' : 'false');
    this.input.removeAttribute('aria-activedescendant');
    if (hasOptions) {
      this.highlight(0, false);
    }
  }

  /** One titled group; its options are numbered from `index`. */
  private groupSection(group: SearchGroup, query: string, index: number): HTMLElement {
    const key = group.key.replace(/[^a-z0-9_-]/gi, '');
    const section = document.createElement('div');
    section.className = 'nowo-search__group';
    section.setAttribute('role', 'group');
    section.dataset.group = key;
    const heading = document.createElement('div');
    heading.className = 'nowo-search__group-label';
    heading.id = `${this.idPrefix}-group-${key}`;
    heading.textContent = group.label;
    section.setAttribute('aria-labelledby', heading.id);
    if (key === 'recent') {
      const clear = document.createElement('button');
      clear.type = 'button';
      clear.className = 'nowo-search__group-action';
      clear.dataset.nowoSearchClearRecent = '';
      clear.textContent = this.config.labels.clearRecent;
      heading.append(clear);
    }
    section.append(heading);
    for (const item of group.items.filter((row) => isSafeUrl(row.url))) {
      section.append(this.option(item, key, query, index++));
    }
    if (group.more && isSafeUrl(group.more.url)) {
      section.append(this.option({ title: group.more.label, subtitle: '', url: group.more.url, kind: 'action' }, key, '', index, true));
    }
    return section;
  }

  private option(item: SearchItem, groupKey: string, query: string, index: number, more = false): HTMLAnchorElement {
    const kind = (item.kind ?? groupKey).replace(/[^a-z0-9_-]/gi, '');
    const link = document.createElement('a');
    link.className = more ? 'nowo-search__option nowo-search__option--more' : 'nowo-search__option';
    link.href = item.url;
    link.id = `${this.idPrefix}-option-${index}`;
    link.tabIndex = -1;
    link.setAttribute('role', 'option');
    link.setAttribute('aria-selected', 'false');
    link.dataset.title = item.title;
    link.dataset.subtitle = item.subtitle;
    link.dataset.kind = kind;
    if (more) {
      link.dataset.more = '';
    }

    const icon = document.createElement('span');
    icon.className = 'nowo-search__option-icon';
    icon.setAttribute('aria-hidden', 'true');
    // Server-rendered SVG from the application's icon set (UX Icons), cleaned before it reaches the page; markup that
    // is not a single drawing-only <svg> falls back to the kind icon.
    const svg = item.icon && !LOCAL_GROUPS.has(groupKey) ? sanitizeSvg(item.icon) : null;
    if (svg !== null) {
      icon.append(svg);
    } else {
      const template =
        this.root.querySelector<HTMLTemplateElement>(`template[data-nowo-search-icon="${kind}"]`) ??
        this.root.querySelector<HTMLTemplateElement>('template[data-nowo-search-icon="item"]');
      if (template) {
        icon.append(template.content.cloneNode(true));
      }
    }
    link.append(icon);

    const text = document.createElement('span');
    text.className = 'nowo-search__option-text';
    const title = document.createElement('span');
    title.className = 'nowo-search__option-title';
    appendHighlighted(title, item.title, query);
    text.append(title);
    if (item.subtitle !== '') {
      const subtitle = document.createElement('span');
      subtitle.className = 'nowo-search__option-subtitle';
      appendHighlighted(subtitle, item.subtitle, query);
      text.append(subtitle);
    }
    link.append(text);

    if (item.shortcut) {
      const shortcut = document.createElement('kbd');
      shortcut.className = 'nowo-search__option-shortcut';
      shortcut.textContent = item.shortcut;
      link.append(shortcut);
    }
    if (item.badge) {
      const badge = document.createElement('span');
      badge.className = `nowo-search__badge nowo-search__badge--${item.badge.tone.replace(/[^a-z0-9_-]/gi, '')}`;
      badge.textContent = item.badge.label;
      link.append(badge);
    }
    const enter = document.createElement('kbd');
    enter.className = 'nowo-search__option-enter';
    enter.setAttribute('aria-hidden', 'true');
    enter.textContent = '↵';
    link.append(enter);

    return link;
  }

  private options(): HTMLElement[] {
    return Array.from(this.results.querySelectorAll<HTMLElement>('[role="option"]'));
  }

  private highlight(index: number, scroll = true): void {
    const options = this.options();
    options.forEach((option, i) => option.setAttribute('aria-selected', i === index ? 'true' : 'false'));
    this.active = index;
    const option = options[index];
    if (option) {
      this.input.setAttribute('aria-activedescendant', option.id);
      if (scroll && typeof option.scrollIntoView === 'function') {
        option.scrollIntoView({ block: 'nearest' });
      }
    }
  }

  private go(option: HTMLElement, newTab: boolean): void {
    if (option.dataset.filterValue !== undefined && this.pending !== null) {
      this.input.value = completeFilter(this.input.value, this.pending, option.dataset.filterValue);
      this.input.focus();
      this.renderChips();
      this.refresh();
      return;
    }
    const url = option.getAttribute('href') ?? '';
    if (!isSafeUrl(url)) {
      return;
    }
    if (this.config.recent.enabled && !('more' in option.dataset)) {
      const picked = { title: option.dataset.title ?? '', subtitle: option.dataset.subtitle ?? '', url, kind: option.dataset.kind ?? 'page' };
      if (this.config.recent.revalidateUrl) {
        rememberRecentRef(this.config.recent.storageKey, picked, this.config.recent.max);
      } else {
        rememberRecent(this.config.recent.storageKey, picked, this.config.recent.max);
      }
    }
    const detail: NavigateDetail = { url, newTab };
    const proceed = this.root.dispatchEvent(new CustomEvent('nowo-search:navigate', { bubbles: true, cancelable: true, detail }));
    if (!proceed) {
      this.close(false);
      return;
    }
    if (newTab) {
      window.open(url, '_blank', 'noopener');
      return;
    }
    this.close(false);
    window.location.assign(url);
  }

  /** Recents of the idle list: the stored rows, or (revalidation) only what the server confirmed for this opening. */
  private idleRecent(): SearchItem[] {
    if (!this.config.recent.enabled) {
      return [];
    }
    if (this.config.recent.revalidateUrl) {
      return this.recentRows ?? [];
    }
    return readRecent(this.config.recent.storageKey, this.config.recent.max);
  }

  /**
   * Asks the server which stored references the viewer may still open (POST, CSRF header) and keeps only those —
   * in storage too. Until it answers nothing is shown; an error shows nothing.
   */
  private revalidateRecent(): void {
    const url = this.config.recent.revalidateUrl;
    if (!this.config.recent.enabled || !url) {
      return;
    }
    this.recentRequest?.abort();
    this.recentRows = null;
    const refs = readRecentRefs(this.config.recent.storageKey, this.config.recent.max);
    if (refs.length === 0) {
      this.recentRows = [];
      return;
    }
    const request = new AbortController();
    this.recentRequest = request;
    void fetch(new URL(url, window.location.origin).toString(), {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-CSRF-Token': this.config.recent.csrfToken ?? '' },
      credentials: 'same-origin',
      body: JSON.stringify({ refs }),
      signal: request.signal,
    })
      .then(async (response) => {
        const data = response.ok ? ((await response.json()) as { items?: SearchItem[] }) : {};
        const items = (Array.isArray(data.items) ? data.items : []).filter((row) => typeof row.title === 'string' && isSafeUrl(row.url));
        const kept = new Set(items.map((row) => row.url));
        // Only a real answer prunes the storage (a 429 or a network error keeps the references for next time).
        if (response.ok) {
          writeRecentRefs(
            this.config.recent.storageKey,
            refs.filter((ref) => kept.has(ref.url)),
            this.config.recent.max,
          );
        }
        this.recentRows = items.map((row) => ({ title: row.title, subtitle: typeof row.subtitle === 'string' ? row.subtitle : '', url: row.url, kind: row.kind ?? 'page' }));
      })
      .catch(() => {
        this.recentRows = [];
      })
      .finally(() => {
        if (this.recentRequest === request) {
          this.recentRequest = null;
          if (this.isOpen && this.request === null) {
            this.refresh();
          }
        }
      });
  }

  /** Shows the complete filter tokens of the field as chips (click one to remove it). */
  private renderChips(): void {
    const filters = this.config.filters;
    if (!filters || !this.chips) {
      return;
    }
    this.chips.replaceChildren();
    for (const token of parseFilterTokens(this.input.value, filters.keys)) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'nowo-search__chip';
      chip.dataset.token = token.raw;
      chip.title = filters.remove;
      chip.setAttribute('aria-label', `${filters.remove}: ${token.raw}`);
      chip.textContent = token.raw;
      this.chips.append(chip);
    }
  }

  private removeChip(event: Event): void {
    const chip = (event.target as Element | null)?.closest<HTMLElement>('[data-token]');
    if (!chip) {
      return;
    }
    event.preventDefault();
    this.input.value = removeFilterToken(this.input.value, chip.dataset.token ?? '');
    this.renderChips();
    this.input.focus();
    this.refresh();
  }

  /** Suggestions for the `key:prefix` being typed (only values the viewer may see, from the server). */
  private async fetchFilterValues(pending: PendingFilter, valuesUrl: string): Promise<void> {
    this.cancel();
    const request = new AbortController();
    this.request = request;
    this.setLoading(true);
    const url = new URL(valuesUrl, window.location.origin);
    url.searchParams.set('key', pending.key);
    url.searchParams.set('q', pending.prefix);
    if (this.scopeId !== '') {
      url.searchParams.set('scope', this.scopeId);
    }
    try {
      const response = await fetch(url.toString(), { headers: { Accept: 'application/json' }, credentials: 'same-origin', signal: request.signal });
      const data = response.ok ? ((await response.json()) as { values?: Array<{ value: string; label: string }> }) : {};
      const values = (Array.isArray(data.values) ? data.values : []).filter((value) => typeof value.value === 'string' && value.value !== '');
      if (this.request === request) {
        this.request = null;
        this.setLoading(false);
      }
      // No suggestion (none visible, or an error): the text is searched as typed.
      if (values.length === 0) {
        this.pending = null;
        this.searchText();
        return;
      }
      this.renderFilterValues(values);
    } catch (error) {
      if (this.request === request) {
        this.request = null;
        this.setLoading(false);
      }
      if ((error as Error).name !== 'AbortError') {
        this.pending = null;
        this.searchText();
      }
    }
  }

  private renderFilterValues(values: Array<{ value: string; label: string }>): void {
    this.renderList([], '');
    if (this.config.filters) {
      const groupKey = 'filter-values';
      const section = document.createElement('div');
      section.className = 'nowo-search__group';
      section.setAttribute('role', 'group');
      section.dataset.group = groupKey;
      const heading = document.createElement('div');
      heading.className = 'nowo-search__group-label';
      heading.id = `${this.idPrefix}-group-${groupKey}`;
      heading.textContent = this.config.filters.values;
      section.setAttribute('aria-labelledby', heading.id);
      section.append(heading);
      values.forEach((value, index) => {
        const option = this.option({ title: typeof value.label === 'string' && value.label !== '' ? value.label : value.value, subtitle: '', url: '/', kind: 'item' }, groupKey, this.pending?.prefix ?? '', index);
        option.removeAttribute('href');
        option.dataset.filterValue = value.value;
        section.append(option);
      });
      this.results.append(section);
      this.input.setAttribute('aria-expanded', 'true');
      this.highlight(0, false);
    }
    this.status.textContent = '';
    this.syncPopover();
  }

  /** "See all results" as the last row, when the results page is on (never for a `>` query). */
  private appendSeeAll(query: string): void {
    const results = this.config.results;
    const prefix = this.config.actionPrefix ?? '';
    if (!results || !isSafeUrl(results.url) || (prefix !== '' && query.startsWith(prefix))) {
      return;
    }
    const url = new URL(results.url, window.location.origin);
    url.searchParams.set('q', query);
    if (this.scopeId !== '') {
      url.searchParams.set('scope', this.scopeId);
    }
    const section = document.createElement('div');
    section.className = 'nowo-search__group nowo-search__group--see-all';
    section.dataset.group = 'see-all';
    section.append(this.option({ title: results.label, subtitle: '', url: `${url.pathname}${url.search}`, kind: 'action' }, 'see-all', '', this.options().length, true));
    this.results.append(section);
  }

  private listen(target: EventTarget, type: string, listener: EventListener): void {
    target.addEventListener(type, listener);
    this.listeners.push([target, type, listener]);
  }

  private part<T extends HTMLElement = HTMLElement>(name: string): T {
    const el = this.root.querySelector<T>(`[data-part="${name}"]`);
    if (!el) {
      throw new Error(`nowo-search: missing [data-part="${name}"]`);
    }
    return el;
  }
}
