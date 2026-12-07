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
