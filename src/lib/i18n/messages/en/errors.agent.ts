export const agentErrors = {
  LLM_CONFIG_INCOMPLETE: "Model settings are incomplete. Finish them in Settings first.",
  JD_EMPTY: "The job description is empty. Paste its text or a link to it.",
  GENERATE_TEMPLATE_NOT_FOUND: "This template no longer exists.",
  RAW_INPUT_EMPTY: "The experience has no description yet. Paste one first.",

  RUN_FAILED: "The run failed.",
  JD_FETCH_RATE_LIMITED: "The job site is limiting requests (HTTP 429). Try again later or paste the job description.",
  JD_FETCH_FAILED: "Could not read the job link. {detail}",
  JD_URL_UNREADABLE: "Couldn't read this link. Paste the job description text instead.",
  JD_TEXT_MISSING: "No job description was given. Paste its text or a link to it.",
  JD_NOT_RECOGNIZED: "Couldn't find a job description in this text. Check that you pasted the whole posting.",
  RESUME_OUTPUT_INVALID: "The model's result wasn't in the expected format, so no resume could be read from it.",
  DISTILL_OUTPUT_INVALID: "The model's result wasn't in the expected format. The highlights weren't changed.",
  ASSISTANT_OUTPUT_INVALID: "The assistant's reply wasn't in the expected format.",

  STREAM_CONNECTION_LOST: "The connection was lost before the result arrived. Try again.",
  DISTILL_RESULT_MISSING: "No usable result came back.",
  ASSISTANT_RESULT_MISSING: "No usable reply came back.",
  UNEXPECTED_ERROR: "Something went wrong. Try again.",
};
