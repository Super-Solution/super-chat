// The strings the native views share with the web ones, chosen by the thread's locale.

import { enLabels, mergeLabels, zhTW, type Labels, type LabelsOverride } from "@supersolutions/super-chat-ui-core";

const TRADITIONAL = /^zh[-_](hant|tw|hk|mo)/i;

export const nativeLabels = (locale?: string, override?: LabelsOverride): Labels =>
  mergeLabels(mergeLabels(enLabels, locale && TRADITIONAL.test(locale) ? zhTW : {}), override ?? {});
