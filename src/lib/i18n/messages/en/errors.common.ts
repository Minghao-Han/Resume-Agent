export const commonErrors = {
  INTERNAL_ERROR: "Server error: {detail}",
  INVALID_REQUEST: "The request isn't valid.",
  JSON_REQUIRED: "The request body must be JSON.",
  NOT_FOUND: "This item wasn't found. It may have been deleted.",
  NETWORK_ERROR: "Couldn't reach the server. Check that the app is running, then try again.",
  INVALID_SERVER_RESPONSE: "The server returned an invalid response (status {status}).",
  REQUEST_FAILED: "The request failed (status {status}).",
};
