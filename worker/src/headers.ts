const CONDITIONAL_HEADERS = ['If-None-Match', 'If-Modified-Since', 'If-Match', 'If-Unmodified-Since', 'If-Range'];

/** Copy of the headers without cache validators, so the assets binding never answers 304. */
export function withoutConditionalHeaders(headers: Headers): Headers {
  const copy = new Headers(headers);
  for (const name of CONDITIONAL_HEADERS) copy.delete(name);
  return copy;
}
