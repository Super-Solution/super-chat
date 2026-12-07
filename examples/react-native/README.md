# Native example

Build the workspace, then pack the native binding into this directory. This
example is outside the workspace and installs the packed library.

```sh
# From the workspace root
pnpm build
pnpm --dir packages/bindings/react-native pack --pack-destination ../../../examples/react-native
cd examples/react-native
npm install --workspaces=false
npm run export
npm start
```

The example streams synthetic responses from a local scripted transport.

- **Conversation** simulates streaming text. Send `Slow reply` to test Stop or
  `Retry example` to interrupt the first reply and try Retry. The attachment
  button stages a bundled image.
- **Cards** shows one fixture for each built-in kind and a malformed chart.
  Decisions are recorded in memory and reset when switching tabs.
- **Long history** loads 1,000 synthetic messages. Send `Slow reply` and
  scroll the history while the reply streams.
