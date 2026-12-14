# Third-party notices and credits

## Presage SmartSpectra SDK

- Package: `@smartspectra/node-sdk` (version 3.5.x), installed from npm by `npm install`.
- Copyright © 2026 Presage Security, Inc. d/b/a Presage Technologies. All rights reserved.
- Proprietary. It is made available under Presage's Terms of Service: <https://physiology.presagetech.com/tos>.
- **It is not redistributed in this repository.** No Presage files, binaries or models are committed here.
- Breathbeat's MIT licence (`LICENSE`) covers Breathbeat's own source code only. It does not cover the SDK.
- Breathbeat's Electron wiring follows the pattern in the SDK documentation (<https://presagetech.com/docs/smartspectra-sdk/nodejs.md>) and the `electron-quickstart` sample in <https://github.com/Presage-Security/SmartSpectra>: `bindSmartSpectraIpc` in the main process, the SDK preload bridge, and `SmartSpectraSDK` in the renderer. Breathbeat's code was written for this project; no sample code was copied.
- The SDK package ships its own third-party notices (for example FFmpeg, under the LGPL) in `node_modules/@smartspectra/node-sdk/`.
- "Presage" and "SmartSpectra" are trademarks of Presage Technologies. Breathbeat isn't affiliated with or endorsed by Presage.

## Build and runtime tools

- Electron: MIT licence, <https://github.com/electron/electron>
- esbuild: MIT licence, <https://github.com/evanw/esbuild>

## Audio

All music and sound effects are synthesised at run time with the Web Audio API. No recordings or samples are used.
