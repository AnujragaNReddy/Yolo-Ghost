/** Wraps a handler so thrown errors become JSON responses. */
export const h = (fn) => async (req, res) => {
  try {
    const out = await fn(req, res);
    if (out !== undefined && !res.headersSent) res.json(out);
  } catch (e) {
    if (!res.headersSent) res.status(e.status || 400).json({ error: e.message || 'Something went wrong' });
  }
};

export const fail = (status, message) => Object.assign(new Error(message), { status });

export const str = (v, max = 5000) => String(v ?? '').slice(0, max);
