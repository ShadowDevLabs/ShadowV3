// The notice before desktop join (src/client/roblox-join.js) turns on. Shared by the Roblox page and
// Settings so both say the same thing. `ui`: the shell's shadowUI, when reachable.
export const DESKTOP_JOIN_KEY = "roblox-desktop-join";

const TITLE = "Play games that aren't made for web?";
// When a game Roblox just refused for web (or one it refused before) is the reason for asking.
export const REFUSED_TITLE = "This game isn't made for web. Play it anyway?";
const MESSAGE =
  "At your own risk. Shadow joins these games the way Roblox's desktop app does. Roblox hasn't tested them in a browser, so some will crash or not load. Roblox's terms don't allow playing through unofficial clients, so Roblox could take action on your account. If your browser can't connect to one of these games itself, its traffic may run through Shadow's server instead.";

/** Resolves true if the user accepts. */
export async function confirmDesktopJoin(ui, title = TITLE) {
  if (ui?.dialog) return (await ui.dialog({ title, message: MESSAGE, confirm: "Turn on", danger: true })) !== null;
  return confirm(`${title}\n\n${MESSAGE}`);
}

/** Binds a checkbox to the setting, asking first whenever it's turned on. */
export async function bindDesktopJoin(input, settings, ui) {
  input.checked = (await settings.get(DESKTOP_JOIN_KEY)) === true;
  input.addEventListener("change", async () => {
    if (input.checked && !(await confirmDesktopJoin(ui))) {
      input.checked = false;
      return;
    }
    await settings.set(DESKTOP_JOIN_KEY, input.checked);
  });
}
