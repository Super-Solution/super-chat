// The strings the native views share with the web ones, chosen by the thread's locale.

import { enLabels, mergeLabels, zhTW, type Labels, type LabelsOverride } from "@supersolutions/super-chat-ui-core";

const TRADITIONAL = /^zh[-_](hant|tw|hk|mo)/i;

// On a phone the panel is a sheet, so its handle changes the height and not the width.
const PHONE_ZH: LabelsOverride = { ...zhTW, panel: { ...zhTW.panel, resize: "調整面板高度" } };

export const nativeLabels = (locale?: string, override?: LabelsOverride): Labels =>
  mergeLabels(mergeLabels(enLabels, locale && TRADITIONAL.test(locale) ? PHONE_ZH : {}), override ?? {});
