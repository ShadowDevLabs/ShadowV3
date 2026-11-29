# Roblox WebClient runtime probe

Run the official JavaScript glue and WebAssembly module locally in a cross-origin-isolated browser page. The engine loads its filesystem index. The probe stops at that checkpoint, before game main, networking, or authentication. The count is the number of index entries, not the number of downloaded assets.

For the tested build, put these three matching files in one directory:

- WebClient.wasm
- WebClient.js
- WebClient.fsindex.txt

The tested upload is version-1ef59424f70d4932. Its public package root is https://setup.rbxcdn.com/webclient/version-1ef59424f70d4932-RobloxWebClient/. The WASM SHA-256 is be370a4446dcfce62635f7e6d271526b15e2099507fb7250b2d3360eacd4a61f.

From the repository root run:

```sh
node prototype/webclient/serve.mjs /path/to/engine-files
```

Open the printed loopback address in Chromium. This build reports 2,913 indexed assets after initialization. It uses shared WebAssembly memory and starts worker threads. The Node server only serves the three engine files and the two probe files. No npm install or credentials are required.

## Run inside Shadow

Start Shadow with the matching engine files available on disk:

```sh
SHADOW_WEBCLIENT_DIR=/path/to/engine-files npm run shadow
```

Open `shadow://roblox` in the Shadow address bar. **Check local engine** runs the initialization probe inside the tab. Entering a place ID opens Roblox’s own Web Play page through the normal Shadow tab navigation. Roblox controls sign-in, eligibility, and the game join. The local probe and the hosted player are separate paths. A successful probe alone does not establish a live join.

The opt-in setting applies cross-origin isolation to this Shadow instance. Use a prototype instance, since isolation also affects third-party content in other tabs.
