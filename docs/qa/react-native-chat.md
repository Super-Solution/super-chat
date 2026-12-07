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
| Android emulator | The Expo sample built, installed and launched on the x86_64 emulator. The composer accepted typed text with the keyboard open, submitted it, and displayed the synthetic streamed reply. APK SHA-256 `566566d0f54c9b0804bfccb5e9e31308d548623ae5956f9789c31fc97ac52a55`. A short build path and a newer Ninja worked around the Windows path limit. |
| iOS runtime | Pending. The Windows host can run Metro export. iOS runtime checks require a Mac with Xcode or a compatible device build. |

## Native cards and streaming follow-up

Date: 2026-12-07 (UTC+8). Android `sdk_gphone64_x86_64` emulator, API 37,
1080 × 2400. Expo release build with Hermes from the locally packed npm
package. The local example uses scripted SSE and synthetic card fixtures.

- Native entry SHA-256
  `7005f0fe9d91ce0d60f88a8f4fbb1a047916685ee5f969ba92c326d401c03988`.
- Android APK SHA-256
  `81d6878d69ecce353fb45f7f7cf9f4378ce1fb3b33cf1fe653b1b4dd3acecf8f`.

| Check | Result |
| --- | --- |
| `pnpm verify` | Architecture, build, size and TypeScript passed. Vitest ran 105 files with 1,283 passing tests and 10 existing skips. Both byte-for-byte shared fixture checks passed. |
| Existing skipped cases | Three require repeat-guard context, five require checkpoints, one requires both, and one exercises illegal input through the machine API. |
| Packed library | The native Thread and Composer stayed within the 25 KiB gzip budget. The pack contained only the built entries, manifest, licences and documentation. The installed JavaScript entry matched the build. |
| Expo consumer | Android and iOS Hermes exports passed from the same pack. |
| Protocol interop | The native renderer properties were type-checked in both directions against a local tarball of Super Protocol #18. Six contract cases passed. The published package pin is pending the Protocol release. |
| Android composer | The return key inserted a newline. The Send button submitted both lines in one message. A bundled attachment enabled an attachment-only send and could be removed. Composer and Send were reachable with the keyboard open at default, 1.3 and 1.6 font scale. |
| Android local stream | Stop interrupted the slow reply. A scripted stream failure presented Retry, which completed the reply without duplicating the user message. The response displayed Traditional Chinese and an emoji. |
| Android card gallery | Accessibility nodes exposed all 23 built-in fixtures. The chart showed exact values on demand, confirming the sample report updated the card, and an invalid chart showed `card.invalid`. |
| Android long history | The latest of 1,000 messages was visible on entry. Scrolling five times during the slow reply kept older messages on screen. The accessibility viewport showed 11 history rows after scrolling. |

### Emulator frame sample

Each run used five 580 ms swipes from the newest message. The keyboard was
closed before resetting Android's `gfxinfo` counters.

| Scenario | Frames | Android jank | p50 | p95 |
| --- | ---: | ---: | ---: | ---: |
| Settled history | 116 | 66.38% | 18 ms | 42 ms |
| History during scripted reply | 120 | 65.83% | 18 ms | 22 ms |

The emulator reported high jank in both samples. The sparse scripted response
checks scrolling during an active reply. Sustained token load and physical
device frame timing are open.

### Reproduction

1. Build the packed example from [its readme](../../examples/react-native/README.md).
   Open **Conversation**. Type two lines with the keyboard Return key, stage
   and remove the bundled attachment, and use **Send**. Send `Slow reply` and
   tap **Stop**. Send `Retry example`, tap **Retry**, and check for one user
   message and one complete reply.
2. Open **Cards**. Expand **Sample trend** with **Show chart data**. Confirm the
   sample report and check the confirmed state. Scroll to the malformed chart
   and check for the localized failure notice and stable error code.
3. Open **Long history**. Verify that the 1,000th message is visible on entry.
   Start `Slow reply`, dismiss the keyboard, then scroll backward during
   the stream. Read emulator frame timing with `adb shell dumpsys gfxinfo
   io.supersolution.chatnativeexample`.

## Detached server recovery

Date 2026-12-07 (UTC+8). The native example uses a scripted server runner and
the actual AgentClient. It can reproduce a connection loss without a live server.

| Check | Result |
| --- | --- |
| Native recovery and client tests | 32 passed across the recovery controller, runner, and interrupted-turn tests. They cover shared availability probes, thread switches, newer local turns, host history hydration, unreachable servers, same-run replay, empty replay, and different server run IDs. |
| Workspace tests and typecheck | 1,288 passed and 12 skipped across 105 test files before the final stale-probe fix. The 32 targeted tests above include that fix. Workspace TypeScript passed. |
| Same-run replay | The request sequence was `send`, `resume`. Replay kept the original assistant message ID and replaced the partial answer with the complete one. Both snapshot-first and run-start-first streams passed. |
| Shared Protocol fixtures | The conformance suites were rerun against the local Super Protocol fixture checkout and passed 26 tests, including both byte-for-byte comparisons. Ten existing agent-loop cases remain gated. |
| Native bundle | Thread and Composer measured 25.3 KiB gzip. The budget is 25.5 KiB to account for foreground signals and the shared Retry probe. |
| Client and native packages | Build and declaration output passed. The packed native package lists exact internal runtime dependencies and keeps React and React Native as peers. |

Install the two local packs to run the example. [Example readme](../../examples/react-native/README.md)

Open **Server recovery**, send a message, and wait for **Retry**. Tap it and
verify that the single user message remains and the single assistant reply
reads `The existing reply was restored. The server sent one completed answer.`
Repeat the send, then leave and reopen the app instead of tapping **Retry**.
Wait for the partial reply to be replaced as the thread returns to the foreground.

The Client tarball SHA-256 was
`6a9e5f35fff66b35c1b9e30489ca0f8ae616f93d84ffabbc58bd08c6f25f01d7`.
The React Native tarball SHA-256 was
`05420f970da8604782e58231f66a3fd1a2e6afd6a1d8d56ae9711ac29449335d`.

## Packed example on Android and iOS Metro

The final Client and React Native archives were installed into a standalone
Expo SDK 58 example on React Native 0.88.1. Both Android and iOS Hermes exports
passed. The Android API 37 x86_64 emulator used the existing local release host
with that Android bundle and a QA signature. Its APK SHA-256 was
`ab711931f46f65dce5eb816d1214f0dca609865d261de23677d68620a6fb0a38`.

- Android staged and removed an attachment, retried a scripted stream, and
  displayed Traditional Chinese and an emoji. The chart card exposed its
  original data values.
- The **Server recovery** fixture first committed a partial answer. Pressing
  **Retry** restored the completed answer in the same row. A second run also
  recovered after pressing Home and bringing the app back to the foreground.
  Both paths preserved a single user message and cleared the interrupted state.
- At 1.6 system font scale, the emulator opened the composer with the keyboard
  showing, accepted input, and kept Send reachable.
- A standalone bare React Native 0.88.1 app with no Expo dependency built its
  Hermes release APK, installed, and opened Chat with Server recovery available.
  APK SHA-256 `446c8182fce2eee26dabc09a5df3943137a63c8420904395c35a98b090432616`.

## Remaining device checks

- An iOS runtime with Xcode or an iOS device build.
- Chinese, Japanese and Korean IME composition, paste, selection, rotation
  and split-window layouts.
- Live server reconnect and idempotent replay during background, network
  changes and disconnection using a host runner.
- Full TalkBack and VoiceOver focus and activation, system Reduce Motion,
  dark mode, and frame timings on a physical device.
- Form, choice and edit-review actions with the host runner, and remote media
  playback through an app loader.
