/**
 * Shared error handling.
 *
 * `httpError(status, message)` lets route code fail with a precise
 * status; the final handler converts anything unexpected into a
 * generic 500 so stack traces and internals never reach the client.
 */
export function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

/** Wrap an async route handler so rejections reach the error handler. */
export function asyncHandler(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

// eslint-disable-next-line no-unused-vars -- Express needs 4 args here.
export function errorHandler(error, req, res, next) {
  if (error?.code === "LIMIT_FILE_SIZE") {
    return res.status(413).json({ error: "File is too large." });
  }
  const status = error.status || 500;
  if (status >= 500) console.error("[error]", error);
  return res.status(status).json({
    error: status >= 500 ? "Something went wrong on the server." : error.message,
  });
}

export function notFound(req, res) {
  res.status(404).json({ error: `No route for ${req.method} ${req.path}` });
}
