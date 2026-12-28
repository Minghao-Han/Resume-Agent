import { common } from "./common";
import { nav } from "./nav";
import { home } from "./home";
import { experience } from "./experience";
import { generate } from "./generate";
import { resumes } from "./resumes";
import { templates } from "./templates";
import { profile } from "./profile";
import { settings } from "./settings";
import { assistant } from "./assistant";
import { run } from "./run";
import { chat } from "./chat";
import { preview } from "./preview";
import { commonErrors } from "./errors.common";
import { apiErrors } from "./errors.api";
import { frameworkErrors } from "./errors.framework";
import { agentErrors } from "./errors.agent";
import { databaseErrors } from "./errors.database";
import { settingsErrors } from "./errors.settings";

import type { Messages } from "../zh";

export const en: Messages = {
  common, nav, home, experience, generate, resumes, templates, profile, settings, assistant, run, chat, preview,
  /** Error codes. A key here is an ErrorCode (src/lib/errors.ts); the server sends the key, the page shows the text. */
  errors: { ...commonErrors, ...apiErrors, ...frameworkErrors, ...agentErrors, ...databaseErrors, ...settingsErrors },
};
