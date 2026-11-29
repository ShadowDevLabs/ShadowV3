class SettingsManager {
  constructor(user, dbName) {
    this.user = user || "shadow";
    this.dbName = dbName || "settingsDB";
    this.storeName = `${this.user}-settings` || "fluid-settings";
    // One connection per database for the whole page: there are dozens of SettingsManagers.
    const key = `${this.dbName}\0${this.storeName}`;
    SettingsManager.connections ??= new Map();
    if (!SettingsManager.connections.has(key)) SettingsManager.connections.set(key, this.initDB());
    this.dbPromise = SettingsManager.connections.get(key);
    this.dbPromise.then((db) => (this.db = db), () => {});
  }

  initDB() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(this.dbName, 1);

      request.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(this.storeName)) {
          db.createObjectStore(this.storeName);
        }
      };

      request.onsuccess = (e) => resolve(e.target.result);

      request.onerror = (e) => {
        console.error("Settings database error:", e.target.errorCode);
        reject(e.target.errorCode);
      };
    });
  }

  async default(key, value) {
    if (await this.get(key) === undefined) {
      this.set(key, value);
      return "set";
    } else {
      return "preset";
    }
  }

  async toggle(key) {
    const initialVal = await this.get(key);
    if (typeof initialVal === "boolean" || typeof initialVal === "undefined") {
      await this.set(key, !initialVal);
      return "Toggled";
    } else {
      return new TypeError(`Value at ${key} is not a boolean`);
    }
  }

  async set(key, value) {
    try {
      const db = await this.dbPromise;
      return new Promise((resolve, reject) => {
        // The old value (for the "settings" event) and the write in one transaction.
        const transaction = db.transaction([this.storeName], "readwrite");
        const store = transaction.objectStore(this.storeName);
        let oldValue;
        store.get(key).onsuccess = (e) => (oldValue = e.target.result);
        const request = store.put(value, key);
        request.onsuccess = () => {
          resolve();
          const event = new CustomEvent("settings", {
            bubbles: true,
            detail: {
              key: key,
              newValue: value,
              oldValue: oldValue,
              database: this.dbName,
              success: true,
            }
          });
          self.dispatchEvent(event);
          // Other frames (the shell, other internal pages) hear about it here;
          // the "settings" event above only reaches the window that made the change.
          try {
            SettingsManager.channel ??= new BroadcastChannel("shadow-settings");
            SettingsManager.channel.postMessage({ key, database: this.dbName });
          } catch {}
        };
        request.onerror = (e) => {
          reject(e.target.error);
        };
      });
    } catch (error) {
      console.error("Error setting value:", error);
    }
  }

  /**
   * Reads go to IndexedDB every time (another frame may have just written), but the ones asked
   * for together share one transaction: the shell asks for dozens of settings as it starts.
   */
  get(key) {
    return new Promise((resolve, reject) => {
      const batch = (this.batch ??= []);
      batch.push({ key, resolve, reject });
      if (batch.length === 1) this.dbPromise.then(() => queueMicrotask(() => this.readBatch()), () => this.readBatch());
    });
  }

  async readBatch() {
    const batch = this.batch;
    this.batch = null;
    if (!batch) return;
    try {
      const db = await this.dbPromise;
      const store = db.transaction([this.storeName]).objectStore(this.storeName);
      for (const item of batch) {
        const request = store.get(item.key);
        request.onsuccess = () => item.resolve(request.result);
        request.onerror = () => item.reject(request.error);
      }
    } catch (error) {
      console.error("Error getting value:", error);
      for (const item of batch) item.resolve(undefined);
    }
  }

  async remove(key) {
    try {
      const db = await this.dbPromise;
      return new Promise((resolve, reject) => {
        const transaction = db.transaction([this.storeName], "readwrite");
        const store = transaction.objectStore(this.storeName);
        const request = store.delete(key);
        request.onsuccess = () => {
          resolve();
        };
        request.onerror = (e) => {
          reject(e.target.error);
        };
      });
    } catch (error) {
      console.error("Error removing value:", error);
    }
  }

  async clear() {
    try {
      const db = await this.dbPromise;
      return new Promise((resolve, reject) => {
        const transaction = db.transaction([this.storeName], "readwrite");
        const store = transaction.objectStore(this.storeName);
        const request = store.clear();
        request.onsuccess = () => {
          resolve();
        };
        request.onerror = (e) => {
          reject(e.target.error);
        };
      });
    } catch (error) {
      console.error("Error clearing store:", error);
    }
  }
}

export { SettingsManager };