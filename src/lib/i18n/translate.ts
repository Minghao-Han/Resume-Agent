// Shared by server and browser: no server-only imports.
import type { Locale } from "./locales";
import { en } from "./messages/en";
import { zh, type Messages } from "./messages/zh";

/** A message is a string, or one string per plural category chosen by the `count` parameter. */
export type PluralMessage = { one?: string; other: string };

type Leaf = string | PluralMessage;
type KeysOf<T> = { [K in keyof T & string]: T[K] extends Leaf ? K : `${K}.${KeysOf<T[K]>}` }[keyof T & string];

/** Every message key, as a dotted path: "nav.settings", "errors.TEMPLATE_NOT_FOUND". */
export type MessageKey = KeysOf<Messages>;
export type MessageParams = Record<string, string | number>;

/** Looks a message up in the language `locale` and fills in its `{name}` placeholders. */
export type Translate = ((key: MessageKey, params?: MessageParams) => string) & { readonly locale: Locale };

const DICTIONARIES: Record<Locale, Messages> = { zh, en };

function lookup(dictionary: unknown, key: string): Leaf | undefined {
  let node: unknown = dictionary;
  for (const part of key.split(".")) {
    if (typeof node !== "object" || node === null) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  if (typeof node === "string") return node;
  if (typeof node === "object" && node !== null && typeof (node as PluralMessage).other === "string") return node as PluralMessage;
  return undefined;
}

function fill(template: string, params?: MessageParams): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => (name in params ? String(params[name]) : whole));
}

/** Whether `key` names a message. For keys built at run time, such as an error code from the server. */
export function hasMessage(key: string): key is MessageKey {
  return lookup(zh, key) !== undefined;
}

export function createTranslator(locale: Locale): Translate {
  const dictionary = DICTIONARIES[locale];
  const plural = new Intl.PluralRules(locale);
  const translate = (key: MessageKey, params?: MessageParams) => {
    const message = lookup(dictionary, key) ?? lookup(zh, key);
    if (message === undefined) return key;
    if (typeof message === "string") return fill(message, params);
    const count = params?.count;
    const form = typeof count === "number" && plural.select(count) === "one" ? (message.one ?? message.other) : message.other;
    return fill(form, params);
  };
  return Object.assign(translate, { locale });
}
