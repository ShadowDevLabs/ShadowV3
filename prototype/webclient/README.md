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

## Run inside Shadow (development only)

Set `SHADOW_WEBCLIENT_DIR` to a directory with the three engine files and start Shadow; the probe is at `/webclient/`. Without it the route doesn't exist: Shadow never streams the ~100 MB engine through its server. Players use **shadow://roblox**, which opens Roblox's official web player; its engine downloads straight from Roblox's CDN when the network allows (`public/assets/js/direct-cdn.js`).
