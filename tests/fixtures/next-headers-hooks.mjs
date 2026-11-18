export async function resolve(specifier, context, nextResolve) {
  if (specifier === "next/headers") {
    return { url: new URL("./next-headers.mjs", import.meta.url).href, shortCircuit: true };
  }
  // Next's subpath modules have no `exports` map; outside a Next build Node needs the file name.
  if (specifier === "next/server" || specifier === "next/navigation") {
    return nextResolve(`${specifier}.js`, context);
  }
  return nextResolve(specifier, context);
}
