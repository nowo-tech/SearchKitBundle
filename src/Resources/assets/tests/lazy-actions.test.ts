import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GlobalSearch } from '../src/global-search';
import type { SearchConfig, SearchItem } from '../src/types';
import { config, markup, q, root } from './support';

const DEBOUNCE = 150;
const ROWS = [
  { title: 'New issue', subtitle: '', url: '/issues/new', kind: 'action', shortcut: 'n i' },
  { title: 'Members', subtitle: 'acme', url: '/projects/acme/members', kind: 'action' },
];

/** A fetch answer the test settles by hand; it rejects like the browser when its signal aborts. */
interface Call {
  url: URL;
  signal: AbortSignal;
  reply: (body: unknown, status?: number) => Promise<void>;
  fail: () => Promise<void>;
}

describe('GlobalSearch lazy empty-query actions (1.14)', () => {
  let search: GlobalSearch;
  let calls: Call[];
  let warn: ReturnType<typeof vi.spyOn>;
  let locationStub: { pathname: string };

  const start = (overrides: Partial<SearchConfig> = {}): GlobalSearch => {
    const cfg = config({ actions: [], actionsUrl: '/search/actions', recent: { enabled: false, max: 8, storageKey: 'test.recent' }, ...overrides });
    document.body.innerHTML = markup(cfg);
    search = new GlobalSearch(root(), cfg);
    search.start();
    return search;
  };
  const input = (): HTMLInputElement => q<HTMLInputElement>('[data-part="input"]');
  const toggle = (): HTMLButtonElement => q<HTMLButtonElement>('[data-part="toggle"]');
  const results = (): HTMLElement => q('[data-part="results"]');
  const options = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[role="option"]')];
  const titles = (): Array<string | undefined> => options().map((o) => o.dataset.title);
  const status = (): string => q('[data-part="status"]').textContent ?? '';
  const hover = (): boolean => root().dispatchEvent(new Event('pointerenter'));
  const shortcut = (): boolean => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }));
  const key = (name: string): boolean => input().dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
  const actionCalls = (): Call[] => calls.filter((call) => call.url.pathname === '/search/actions');
  const searchCalls = (): Call[] => calls.filter((call) => call.url.pathname === '/search');
  const type = async (value: string): Promise<void> => {
    input().value = value;
    input().dispatchEvent(new Event('input', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(DEBOUNCE);
  };

  beforeEach(() => {
    vi.useFakeTimers();
    calls = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (url: string, init: RequestInit) =>
          new Promise((resolve, reject) => {
            const signal = init.signal as AbortSignal;
            const flush = async (): Promise<void> => {
              await vi.advanceTimersByTimeAsync(0);
            };
            signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
            calls.push({
              url: new URL(url),
              signal,
              reply: async (body, code = 200) => {
                resolve({ ok: code >= 200 && code < 300, status: code, json: async () => body });
                await flush();
              },
              fail: async () => {
                reject(new TypeError('network'));
                await flush();
              },
            });
          }),
      ),
    );
    locationStub = { ...window.location, assign: vi.fn(), origin: 'https://app.test', pathname: '/projects/acme' } as unknown as { pathname: string };
    vi.stubGlobal('location', locationStub);
    Element.prototype.scrollIntoView = vi.fn();
    warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    search?.destroy();
    window.localStorage.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('asks nothing on page load and nothing at all without actionsUrl', () => {
    start();
    expect(calls).toHaveLength(0);
    search.destroy();
    start({ actionsUrl: undefined, actions: ROWS });
    hover();
    toggle().click();
    expect(calls).toHaveLength(0);
    expect(titles()).toEqual(['New issue', 'Members']);
    expect(results().hasAttribute('aria-busy')).toBe(false);
    expect(status()).toBe('');
  });

  it('asks once on approach, with the page path and the scope, and shows the rows when opened', async () => {
    start({ scope: { id: 'acme', label: 'Acme' } });
    hover();
    hover();
    toggle().dispatchEvent(new Event('focusin', { bubbles: true }));
    expect(actionCalls()).toHaveLength(1);
    expect(actionCalls()[0]?.url.searchParams.get('from')).toBe('/projects/acme');
    expect(actionCalls()[0]?.url.searchParams.get('scope')).toBe('acme');
    await actionCalls()[0]?.reply({ actions: ROWS });
    expect(q('[data-part="popover"]').hidden).toBe(true);
    expect(status()).toBe('');

    toggle().click();
    expect(titles()).toEqual(['New issue', 'Members']);
    expect(options()[0]?.querySelector('.nowo-search__option-shortcut')?.textContent).toBe('n i');
    expect(status()).toBe('');
    toggle().click();
    toggle().click();
    expect(actionCalls()).toHaveLength(1);
  });

  it('opens and focuses the field at once; the rows arrive politely, without moving the focus', async () => {
    start();
    shortcut();
    expect(document.activeElement).toBe(input());
    expect(search.isOpen).toBe(true);
    expect(status()).toBe('Searching');
    expect(results().getAttribute('aria-busy')).toBe('true');
    expect(root().dataset.state).toBe('open');
    expect(q('[data-part="popover"]').hidden).toBe(true);

    await actionCalls()[0]?.reply({ actions: ROWS });
    expect(document.activeElement).toBe(input());
    expect(titles()).toEqual(['New issue', 'Members']);
    expect(status()).toBe('2 results');
    expect(results().getAttribute('aria-busy')).toBe('false');
    expect(input().getAttribute('aria-expanded')).toBe('true');
    expect(input().getAttribute('aria-activedescendant')).toBe(options()[0]?.id);
    expect(q('[data-part="popover"]').hidden).toBe(false);
    key('ArrowDown');
    expect(input().getAttribute('aria-activedescendant')).toBe(options()[1]?.id);
  });

  it('adds the rows after the ones on screen: same nodes, same active option', async () => {
    window.localStorage.setItem('test.recent', JSON.stringify([{ title: 'Old', subtitle: '', url: '/old', kind: 'page' }]));
    start({ actions: [{ title: 'Host', subtitle: '', url: '/host', kind: 'action' }], recent: { enabled: true, max: 8, storageKey: 'test.recent' } });
    shortcut();
    const before = options();
    expect(titles()).toEqual(['Old', 'Host']);
    key('ArrowDown');
    await actionCalls()[0]?.reply({ actions: ROWS });
    expect(titles()).toEqual(['Old', 'Host', 'New issue', 'Members']);
    expect(options().slice(0, 2)).toEqual(before);
    expect(options()[0]).toBe(before[0]);
    expect(options()[1]).toBe(before[1]);
    expect(document.querySelectorAll('[data-group="actions"]')).toHaveLength(1);
    expect(input().getAttribute('aria-activedescendant')).toBe(before[1]?.id);
    expect(before[1]?.getAttribute('aria-selected')).toBe('true');
    expect(new Set(options().map((o) => o.id)).size).toBe(4);
    expect(status()).toBe('4 results');
  });

  it('waits for the revalidated recents, which go above the actions', async () => {
    window.localStorage.setItem('test.recent', JSON.stringify([{ url: '/old', kind: 'page' }]));
    start({ recent: { enabled: true, max: 8, storageKey: 'test.recent', revalidateUrl: '/search/recent', csrfToken: 't' } });
    shortcut();
    await actionCalls()[0]?.reply({ actions: ROWS });
    expect(titles()).toEqual([]);
    expect(results().getAttribute('aria-busy')).toBe('true');
    await calls.find((call) => call.url.pathname === '/search/recent')?.reply({ items: [{ title: 'Old', subtitle: '', url: '/old', kind: 'page' }] });
    expect(titles()).toEqual(['Old', 'New issue', 'Members']);
    expect(results().getAttribute('aria-busy')).toBe('false');
    expect(status()).toBe('3 results');
  });

  it('lets the typed text win over a late answer', async () => {
    start();
    shortcut();
    await type('bug');
    await searchCalls()[0]?.reply({ groups: [{ key: 'issues', label: 'Issues', total: 1, items: [{ title: 'Bug', subtitle: '', url: '/i/1' }] }] });
    expect(titles()).toEqual(['Bug']);
    expect(results().getAttribute('aria-busy')).toBe('false');
    await actionCalls()[0]?.reply({ actions: ROWS });
    expect(titles()).toEqual(['Bug']);
    expect(status()).toBe('1 results');

    // Back to the empty query: the rows are there, without another call.
    await type('');
    expect(titles()).toEqual(['New issue', 'Members']);
    expect(actionCalls()).toHaveLength(1);
  });

  it('does not touch the list between a keystroke and its search', async () => {
    start({ filters: { keys: ['is'], valuesUrl: '/search/filters', remove: 'Remove', values: 'Values' } });
    shortcut();
    input().value = 'is:';
    await actionCalls()[0]?.reply({ actions: ROWS });
    expect(titles()).toEqual([]);
  });

  it('keeps the minimum-length hint while a short text is typed', async () => {
    start();
    shortcut();
    await type('b');
    expect(status()).toBe('Type 2');
    await actionCalls()[0]?.reply({ actions: ROWS });
    expect(titles()).toEqual(['New issue', 'Members']);
    expect(status()).toBe('Type 2');
  });

  it.each([
    ['a network error', (call: Call) => call.fail()],
    ['a 429', (call: Call) => call.reply({ error: 'rate_limited' }, 429)],
    ['a 401', (call: Call) => call.reply({ error: 'unauthenticated' }, 401)],
    ['an answer that is not ours', (call: Call) => call.reply('<html>')],
    ['a null answer', (call: Call) => call.reply(null)],
  ])('keeps working after %s and asks again on the next open only', async (_name, settle) => {
    start({ actions: [{ title: 'Host', subtitle: '', url: '/host', kind: 'action' }] });
    shortcut();
    await settle(actionCalls()[0] as Call);
    expect(titles()).toEqual(['Host']);
    expect(status()).toBe('');
    expect(results().getAttribute('aria-busy')).toBe('false');
    expect(warn).toHaveBeenCalledTimes(1);

    hover();
    input().dispatchEvent(new Event('focusin', { bubbles: true }));
    expect(actionCalls()).toHaveLength(1);
    await type('bug');
    expect(searchCalls()).toHaveLength(1);
    await type('');

    key('Escape');
    expect(actionCalls()).toHaveLength(1);
    toggle().click();
    expect(actionCalls()).toHaveLength(2);
    await actionCalls()[1]?.reply({ actions: ROWS });
    expect(titles()).toEqual(['Host', 'New issue', 'Members']);
  });

  it('fails without a console line on a page that asked for a quiet console', async () => {
    document.documentElement.dataset.nowoConsole = 'quiet';
    try {
      start();
      shortcut();
      await actionCalls()[0]?.fail();
      expect(warn).not.toHaveBeenCalled();
      key('Escape');
      toggle().click();
      expect(actionCalls()).toHaveLength(2);
    } finally {
      delete document.documentElement.dataset.nowoConsole;
    }
  });

  it.each(['pagehide', 'beforeunload'])('fails without a console line when the person leaves the page (%s)', async (event) => {
    start();
    hover();
    window.dispatchEvent(new Event(event));
    await actionCalls()[0]?.fail();
    expect(warn).not.toHaveBeenCalled();

    // Back from the back/forward cache: the next opening asks again, and a failure is reported again.
    toggle().click();
    expect(actionCalls()).toHaveLength(2);
    await actionCalls()[1]?.fail();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('listens for the end of the page only while a request is pending', async () => {
    const add = vi.spyOn(window, 'addEventListener');
    const remove = vi.spyOn(window, 'removeEventListener');
    const count = (spy: { mock: { calls: unknown[][] } }): number => spy.mock.calls.filter(([type]) => type === 'pagehide' || type === 'beforeunload').length;
    start();
    expect(count(add)).toBe(0);
    hover();
    expect(count(add)).toBe(2);
    expect(count(remove)).toBe(0);
    await actionCalls()[0]?.reply({ actions: ROWS });
    expect(count(remove)).toBe(2);
  });

  it('drops the answer of a scope that was removed and asks again', async () => {
    start({ scope: { id: 'acme', label: 'Acme' } });
    shortcut();
    search.removeScope();
    expect(actionCalls()).toHaveLength(2);
    expect(actionCalls()[0]?.signal.aborted).toBe(true);
    expect(actionCalls()[1]?.url.searchParams.has('scope')).toBe(false);
    await actionCalls()[0]?.reply({ actions: [{ title: 'Scoped', subtitle: '', url: '/scoped', kind: 'action' }] });
    expect(titles()).toEqual([]);
    expect(results().getAttribute('aria-busy')).toBe('true');
    await actionCalls()[1]?.reply({ actions: ROWS });
    expect(titles()).toEqual(['New issue', 'Members']);
    expect(warn).not.toHaveBeenCalled();
  });

  it('forgets the rows of the scope when it is removed later, and asks again on another page', async () => {
    start({ scope: { id: 'acme', label: 'Acme' } });
    shortcut();
    await actionCalls()[0]?.reply({ actions: ROWS });
    search.removeScope();
    expect(titles()).toEqual([]);
    await actionCalls()[1]?.reply({ actions: [] });
    expect(titles()).toEqual([]);
    expect(status()).toBe('');

    // A header kept across client-side visits.
    locationStub.pathname = '/other';
    hover();
    expect(actionCalls()).toHaveLength(3);
    expect(actionCalls()[2]?.url.searchParams.get('from')).toBe('/other');
  });

  it('aborts on destroy and never touches the page afterwards', async () => {
    start();
    shortcut();
    const html = root().innerHTML;
    search.destroy();
    expect(actionCalls()[0]?.signal.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(root().innerHTML).toBe(html);
    expect(warn).not.toHaveBeenCalled();
  });

  it('stays closed when the answer arrives after Esc', async () => {
    start();
    shortcut();
    key('Escape');
    await actionCalls()[0]?.reply({ actions: ROWS });
    expect(q('[data-part="popover"]').hidden).toBe(true);
    expect(document.activeElement).toBe(toggle());
    expect(titles()).toEqual([]);
  });

  it('keeps only well-formed rows with a safe URL, and no icon markup', async () => {
    start();
    shortcut();
    const rows = [
      null,
      { title: 5, url: '/x' },
      { title: 'Evil', url: 'javascript:alert(1)' },
      { title: 'Off', url: '//evil.test' },
      { title: 'No url' },
      { title: 'Bare', url: '/bare', shortcut: 3, icon: '<svg onload="x"></svg>' } as unknown as SearchItem,
    ];
    await actionCalls()[0]?.reply({ actions: rows });
    expect(titles()).toEqual(['Bare']);
    expect(options()[0]?.dataset.kind).toBe('action');
    expect(options()[0]?.querySelector('.nowo-search__option-shortcut')).toBeNull();
  });
});
