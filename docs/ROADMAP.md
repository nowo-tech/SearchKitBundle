# Roadmap

Changes that wait for a major version. Released changes are in the [CHANGELOG](CHANGELOG.md).

## Candidates for 2.0

- **`actions.empty_query: auto` as the default** (opt-in since 1.14.0): pages stop running the action providers. It
  changes what a page carries and the context the providers get, so it is not for a minor version. See
  [USAGE](USAGE.md#when-the-actions-are-computed-1140).
- Removal of the deprecated scope and user ports of 1.7 (`SearchScopeResolverInterface`, `SearchQuery::$user`): see
  [UPGRADING](UPGRADING.md).
