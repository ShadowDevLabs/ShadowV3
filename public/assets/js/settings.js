import { SettingsManager } from "./settings_manager.js";

const settings = new SettingsManager();
const titleInput = document.getElementById("title");
const iconInput = document.getElementById("icon");
const presetInput = document.getElementById("premadecloaks");
const presets = {
  search: ["Google Search", "Google Search.png"],
  drive: ["Google Drive", "Google Drive.png"],
  youtube: ["YouTube", "YouTube.png"],
  gmail: ["Gmail", "Gmail.png"],
  calendar: ["Google Calendar", "Calendar.png"],
  meets: ["Google Meet", "Meet.png"],
  classroom: ["Google Classroom", "Classroom.svg"],
  canvas: ["Canvas", "Canvas.ico"],
  zoom: ["Zoom", "Zoom.ico"],
  khan: ["Khan Academy", "Khan Academy.ico"],
};

const renamedIcons = {
  "Google Search.ico": "Google Search.png",
  "Google Drive.ico": "Google Drive.png",
  "YouTube.ico": "YouTube.png",
  "Gmail.ico": "Gmail.png",
  "Calendar.ico": "Calendar.png",
  "Meet.ico": "Meet.png",
  "Classroom.png": "Classroom.svg",
};

function cloakIcon(icon = "") {
  return String(icon ?? "").replace(/(\/cloaks\/)([^/]+)$/, (match, dir, file) =>
    dir + (renamedIcons[file] ?? file));
}

if (titleInput && iconInput && presetInput) {
  const refreshInputs = (tab = {}) => {
    titleInput.value = tab.title ?? "";
    iconInput.value = cloakIcon(tab.icon);
    presetInput.value = Object.keys(presets).find((key) => {
      const [title, icon] = presets[key];
      return titleInput.value === title && iconInput.value === `/assets/imgs/icons/cloaks/${icon}`;
    }) ?? "random";
  };
  const saveInputs = () => settings.set("tab", {
    title: titleInput.value,
    icon: iconInput.value.trim(),
  });

  refreshInputs(await settings.get("tab"));
  titleInput.addEventListener("input", saveInputs);
  iconInput.addEventListener("input", saveInputs);
  self.setCloak = () => {
    const preset = presets[presetInput.value];
    if (!preset) return self.resetTab();
    const [title, icon] = preset;
    refreshInputs({ title, icon: `/assets/imgs/icons/cloaks/${icon}` });
    return saveInputs();
  };
  self.resetTab = () => {
    refreshInputs();
    return settings.set("tab", {});
  };
}

if (!titleInput || window === top) {
  const documents = [document];
  try {
    if (!titleInput && window !== top && parent.location.href === "about:blank" && parent === top) {
      documents.push(parent.document);
    }
  } catch {}

  const targets = documents.map((doc) => {
    const favicon = doc.querySelector("link[rel='icon']");
    return { doc, favicon, title: doc.title, icon: favicon?.getAttribute("href") };
  });
  async function updateTab() {
    const tab = await settings.get("tab");
    for (const target of targets) {
      const { doc, title, icon } = target;
      const nextTitle = tab?.title || title;
      if (doc.title !== nextTitle) doc.title = nextTitle;
      const nextIcon = cloakIcon(tab?.icon) || icon;
      if (!target.favicon && nextIcon) {
        target.favicon = doc.createElement("link");
        target.favicon.rel = "icon";
        doc.head.appendChild(target.favicon);
      }
      if (nextIcon) {
        if (doc === document) {
          target.favicon.setAttribute("href", nextIcon);
        } else {
          // A relative user icon belongs to Shadow's origin, even in an about:blank popup.
          const url = document.createElement("a");
          url.href = nextIcon;
          target.favicon.href = url.href;
        }
      } else {
        target.favicon?.removeAttribute("href");
      }
    }
  }
  window.addEventListener("settings", (event) => {
    if (event.detail.key === "tab") updateTab();
  });
  if (typeof BroadcastChannel === "function") {
    const channel = new BroadcastChannel("shadow-settings");
    channel.addEventListener("message", (event) => {
      if (event.data?.key === "tab" && event.data.database === settings.dbName) updateTab();
    });
  }
  updateTab();
}

if (await settings.get("close-protection")) {
  try {
    top.onbeforeunload = (event) => {
      event.preventDefault();
      return true;
    };
  } catch {}
}
