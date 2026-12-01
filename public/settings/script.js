// The shell's modal when it's reachable (covers the whole window), the browser's alert() otherwise.
function shadowNotice(title, message) {
  try {
    const ui = window.top.shadowUI;
    if (ui) return ui.dialog({ title, message, confirm: "Got it", cancel: false, icon: "M480-280q17 0 28.5-11.5T520-320v-160q0-17-11.5-28.5T480-520q-17 0-28.5 11.5T440-480v160q0 17 11.5 28.5T480-280Zm0-320q17 0 28.5-11.5T520-640q0-17-11.5-28.5T480-680q-17 0-28.5 11.5T440-640q0 17 11.5 28.5T480-600Zm0 520q-83 0-156-31.5T197-197q-54-54-85.5-127T80-480q0-83 31.5-156T197-763q54-54 127-85.5T480-880q83 0 156 31.5T763-763q54 54 85.5 127T880-480q0 83-31.5 156T763-197q-54 54-127 85.5T480-80Z" });
  } catch {}
  alert(message);
}

fetch('themes.json')
  .then(response => response.json())
  .then(themes => {
    const themesContainer = document.getElementById('themes-container');

    themes.forEach(theme => {
      const themeDiv = document.createElement('div');
      themeDiv.classList.add('theme');
      themeDiv.onclick = () => {
        changeTheme(theme.value).then(() => window.fillCustomPickers?.());
      };
      // Each card previews its theme. The colours go in as variables once; the hover and the
      // underline are CSS (settings.css, .theme), so nothing is restyled while the pointer moves.
      for (const key of ['primary', 'text', 'border', 'accent', 'accent-light']) {
        themeDiv.style.setProperty(`--t-${key}`, theme.css[key]);
      }

      const colorDiv = document.createElement('div');
      colorDiv.classList.add('color');
      colorDiv.style.background = `linear-gradient(135deg, ${theme.css['primary']}, ${theme.css['secondary']}, ${theme.css['accent']}, ${theme.css['accent-light']})`;

      themeDiv.appendChild(colorDiv);
      themeDiv.appendChild(document.createTextNode(theme.name));

      themesContainer.appendChild(themeDiv);
    });
  })
  .catch(error => console.error('Error loading themes:', error));


function abtblank() {
  const url = window.location.href;
  const width = window.innerWidth;
  const height = window.innerHeight;

  let inFrame;

  try {
    inFrame = window !== top;
  } catch (e) {
    inFrame = true;
  }

  if (!inFrame && !navigator.userAgent.includes("Firefox")) {
    const popup = window.open("about:blank", `width=${width},height=${height}`);

    if (!popup || popup.closed) {
      shadowNotice("Allow pop-ups to hide Shadow", "Your browser blocked the pop-up that hides Shadow from your history. Allow pop-ups and redirects for this site, then try again.");
    } else {
      const doc = popup.document;
      const iframe = doc.createElement("iframe");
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

async function wispURLOption() {
  const wispSelection = document.getElementById('wispSelection');
  const customWispURL = document.getElementById('wispURL');
  const setWispUrlBtn = document.getElementById('wispBtn');

  if (wispSelection.value === 'custom') {
    customWispURL.value = await window.settings.get("server");
    customWispURL.style.display = 'block';
    setWispUrlBtn.style.display = 'flex';
  } else {
    customWispURL.style.display = 'none';
    setWispUrlBtn.style.display = 'none';
    await window.settings.set("server", `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/g4n8q2x/`);
    top.tabs.setTransport();
  }
}