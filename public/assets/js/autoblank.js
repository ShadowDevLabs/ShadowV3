// The shell's modal when it's reachable (covers the whole window), the browser's alert() otherwise.
function shadowNotice(title, message) {
  try {
    const ui = window.top.shadowUI;
    if (ui) return ui.dialog({ title, message, confirm: "Got it", cancel: false, icon: "M480-280q17 0 28.5-11.5T520-320v-160q0-17-11.5-28.5T480-520q-17 0-28.5 11.5T440-480v160q0 17 11.5 28.5T480-280Zm0-320q17 0 28.5-11.5T520-640q0-17-11.5-28.5T480-680q-17 0-28.5 11.5T440-640q0 17 11.5 28.5T480-600Zm0 520q-83 0-156-31.5T197-197q-54-54-85.5-127T80-480q0-83 31.5-156T197-763q54-54 127-85.5T480-880q83 0 156 31.5T763-763q54 54 85.5 127T880-480q0 83-31.5 156T763-197q-54 54-127 85.5T480-80Z" });
  } catch {}
  alert(message);
}

import { SettingsManager } from "./settings_manager.js";
const settings = new SettingsManager();

if (await settings.get("auto-blank")) abtblank();

function abtblank() {
    const url = location.href;
    const width = window.innerWidth;
    const height = window.innerHeight;


    let inFrame;


    try {
        inFrame = window !== top;
    } catch (e) {
        inFrame = true;
    }


    if (!inFrame && !navigator.userAgent.includes("Firefox")) {
        const popup = window.open(
            "about:blank",
            name,
            `width=${width},height=${height}`,
        );

        if (!popup || popup.closed) {
            shadowNotice("Allow pop-ups to hide Shadow", "Your browser blocked the pop-up that hides Shadow from your history. Allow pop-ups and redirects for this site, then try again.");
        } else {
            const doc = popup.document;
            const iframe = doc.createElement("iframe");
            // Screenshot, picture-in-picture and clipboard features need these inside the cloak window;
            // encrypted-media and autoplay are for Music (Spotify and Apple Music play DRM audio).
            iframe.allow = "display-capture; picture-in-picture; fullscreen; clipboard-read; clipboard-write; encrypted-media; autoplay";
            const style = iframe.style;
            const link = doc.createElement("link");

            iframe.src = url;
            style.position = "fixed";
            style.top = style.bottom = style.left = style.right = 0;
            style.border = style.outline = "none";
            style.width = style.height = "100%";


            doc.head.appendChild(link);
            doc.body.appendChild(iframe);
            window.location.replace("https://google.com");
        }
    }
}