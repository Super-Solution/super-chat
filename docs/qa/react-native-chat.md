# React Native Chat QA

Date: 2026-12-07. Base: Super Chat `22ce460`. Checks below apply to the first
draft of the React Native binding. The example uses a synthetic local stream.

| Check | Result |
| --- | --- |
| `pnpm verify` | Build, typecheck and existing size checks passed. Vitest reported 1,256 passed and 12 skipped across 100 files. |
| Shared fixtures | Both byte-for-byte fixture checks passed when pointed at the raw blobs from Super Protocol `01623bd`. The remaining 10 agent-loop cases are skipped by the existing feature/machine conditions. |
| Native size check | Thread and Composer bundle measured 16.3 KiB gzip with React Native external. |
| Local pack | Manifest has exact internal versions. Files are the manifest, built entry and declarations, source map, readme and licence notices. |
| Expo consumer | Android and iOS Hermes export passed from the packed example. The later iOS bundle also passed, and the installed JavaScript entry matched the local build SHA-256. |
| Android emulator | Work in progress. Initial native build hit the Windows Ninja path limit. Retrying from a shorter checkout path. |
| iOS runtime | Pending. The Windows host can run Metro export. iOS runtime checks require a Mac with Xcode or a compatible device build. |

## Remaining device checks

- Keyboard and IME, including Chinese, Japanese and Korean composition,
  newlines, selection and full Unicode.
- Live server reconnect, deliberate interruption, stop, and duplicate-send
  prevention.
- TalkBack, VoiceOver, larger type, reduced motion, dark mode, and rotations.
- Long-thread frame timings, all supported card interactions and error cases.
