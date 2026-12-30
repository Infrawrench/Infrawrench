try {
  if (globalThis.__graphSubmit) await globalThis.__graphSubmit();
} catch (e) {
  await __host(
    "__error",
    JSON.stringify({
      message: e && e.message ? String(e.message) : String(e),
      stack: e && e.stack ? String(e.stack) : undefined,
    }),
  );
}
