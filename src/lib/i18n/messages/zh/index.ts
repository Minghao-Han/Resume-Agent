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

import type { PluralMessage } from "../../translate";

/**
 * The Chinese messages: the source of truth for which keys exist. Each area has its own file here and
 * a file of the same name under ../en with the same keys.
 */
export const zh = {
  common, nav, home, experience, generate, resumes, templates, profile, settings, assistant, run, chat, preview,
  /** Error codes. A key here is an ErrorCode (src/lib/errors.ts); the server sends the key, the page shows the text. */
  errors: { ...commonErrors, ...apiErrors, ...frameworkErrors, ...agentErrors, ...databaseErrors, ...settingsErrors },
};

type Shape<T> = { [K in keyof T]: T[K] extends string ? string | PluralMessage : Shape<T[K]> };

/** The shape every language's messages must have. A leaf is a string, or plural forms chosen by `count`. */
export type Messages = Shape<typeof zh>;
