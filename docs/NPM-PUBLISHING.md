# Manual npm releases

Configure each package's npm Trusted Publisher with GitHub organization
`Super-Solution`, repository `super-chat`, workflow filename `npm-publish.yml`,
an empty environment, and permission for direct `npm publish`:

- `@supersolutions/super-chat-client`
- `@supersolutions/super-chat-ui-core`
- `@supersolutions/super-chat-router`
- `@supersolutions/super-chat-react`
- `@supersolutions/super-chat-ui`
- `@supersolutions/super-chat-plugin`
- `@supersolutions/super-chat-react-native`
- `@supersolutions/super-chat-web`
- `@supersolutions/super-chat-element`
- `@supersolutions/super-chat-vue`
- `@supersolutions/super-chat-svelte`
- `@supersolutions/super-chat-solid`

This is the order the workflow publishes in.

`@supersolutions/super-harness-core` is released from `Super-Solution/super-harness` and must be on npm first, at
the version these packages pin.

`@supersolutions/super-protocol` is not released from this repository: it comes from
`Super-Solution/super-protocol` (its own `npm-publish.yml`) and must be on npm first, because the
packed packages depend on it. The workflow fails early if the version it packs against is missing
(and, for React Native, if that version does not export `./chat-native`).
The plugin, router and React Native packages pin `@supersolutions/super-protocol` exactly, all at the
same version (`0.6.0`); keep them in step so a host gets a single copy. The old in-repo copy, the Go
and Python ports and `conformance/` were removed in favour of that dependency.

An npm maintainer completes this setup with account 2FA. npm only lets you configure a package that
already exists, so a package that has never been published needs a placeholder version first. Existing versions do not
need to be republished. Configure near the next intended release: a new trust
configuration expires if unused for two days.

For a release, commit the same reviewed version in every package manifest,
then manually run **Publish npm packages** on `main` with that exact version.
Use `latest` for stable versions, or `next` for `X.Y.Z-next.N` versions. The workflow
does not bump versions. It first checks that every manifest has the requested
version, the expected name, and is not `private`. It then installs locked
dependencies, builds once, packs using pnpm to replace `workspace:*` references, and
publishes the packed tarballs in dependency order (core, client, server, ui-core, router, react,
ui, plugin, react-native, web, element, vue, svelte, solid) using npm OIDC. Never run `npm publish` in a package folder: it would ship
the literal `workspace:*` ranges. It uses GitHub-hosted runners and needs no npm secret or
Actions artifact upload. There are no push/PR publication triggers or new tests.

Already published versions cannot be overwritten. A partial release requires
inspection before another dispatch; this workflow does not unpublish, move tags,
or silently skip existing versions. After publication, check every package on the registry
versions and dist-tags. Keep existing tokens until any other consumers have been
accounted for and the first OIDC release has succeeded. No paid usage or secret
changes are authorized by this workflow setup.

See [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/).
