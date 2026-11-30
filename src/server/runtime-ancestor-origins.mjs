// Serialized into createLocationProxy. Keep this function self-contained.
export function installAncestorOrigins(client, realm, location) {
  const descriptor = Object.getOwnPropertyDescriptor(realm.location, "ancestorOrigins");
  if (!descriptor?.get || !realm.DOMStringList) return; // Not exposed in workers or Firefox.

  const { apply, get, has, ownKeys, getOwnPropertyDescriptor } = Reflect;
  const define = Object.defineProperty;
  const stringify = String;
  const includes = Array.prototype.includes;
  const nativeList = apply(descriptor.get, realm.location, []);
  const origins = [];
  for (let parent = client.parentFrame(); typeof parent === "object"; parent = parent.parentFrame()) {
    origins.push(parent.originKey === parent.siteOrigin ? parent.siteOrigin : "null");
  }

  // A shared registry also supports DOMStringList methods borrowed from another
  // proxied realm. Other lists, including IDBDatabase.objectStoreNames, keep
  // their native behavior and native receiver/argument validation.
  const lists = client.box.ancestorOriginLists ??= new WeakMap();
  const lookup = WeakMap.prototype.get;
  const dataFor = (value) => apply(lookup, lists, [value]);
  const isIndex = (key) => typeof key === "string" && /^(0|[1-9]\d*)$/.test(key) && +key < 4294967295;
  const prototype = realm.DOMStringList.prototype;
  const length = getOwnPropertyDescriptor(prototype, "length");
  define(prototype, "length", {
    ...length,
    get: new Proxy(length.get, {
      apply(target, receiver, args) {
        const data = dataFor(receiver);
        return data ? data.length : apply(target, receiver, args);
      },
    }),
  });
  for (const name of ["item", "contains"]) {
    const method = getOwnPropertyDescriptor(prototype, name);
    define(prototype, name, {
      ...method,
      value: new Proxy(method.value, {
        apply(target, receiver, args) {
          const data = dataFor(receiver);
          if (!data) return apply(target, receiver, args);
          if (!args.length) return apply(target, nativeList, args); // Native arity error.
          if (name === "item") return data[(+args[0]) >>> 0] ?? null;
          if (typeof args[0] === "symbol") return apply(target, nativeList, args);
          return apply(includes, data, [stringify(args[0])]);
        },
      }),
    });
  }

  const list = new Proxy(nativeList, {
    get(target, key, receiver) {
      return isIndex(key) ? origins[+key] : get(target, key, receiver);
    },
    has(target, key) {
      return isIndex(key) ? +key < origins.length : has(target, key);
    },
    ownKeys(target) {
      return [...origins.keys()].map(stringify).concat(ownKeys(target).filter(key => !isIndex(key)));
    },
    getOwnPropertyDescriptor(target, key) {
      if (!isIndex(key)) return getOwnPropertyDescriptor(target, key);
      if (+key < origins.length) return { value: origins[+key], writable: false, enumerable: true, configurable: true };
    },
    set(target, key, value, receiver) {
      return isIndex(key) ? true : Reflect.set(target, key, value, receiver);
    },
    defineProperty(target, key, value) {
      return isIndex(key) ? true : Reflect.defineProperty(target, key, value);
    },
    deleteProperty(target, key) {
      return isIndex(key) ? +key >= origins.length : Reflect.deleteProperty(target, key);
    },
  });
  lists.set(list, origins);
  define(location, "ancestorOrigins", {
    ...descriptor,
    get: new Proxy(descriptor.get, { apply: () => list }),
  });
}
