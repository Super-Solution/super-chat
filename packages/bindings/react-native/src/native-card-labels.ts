const english = {
  invalid: "This card contains invalid data.",
  failed: "This card could not be displayed.",
  expired: "This card is no longer available.",
  unsupported: "This card is not supported here yet.",
  noChartData: "No chart data to display.",
  rightAxis: "Right axis",
  candleSummary: "Open, high, low, and close",
  open: "Open",
  high: "High",
  low: "Low",
  close: "Close",
  volume: "Volume",
  additionalSeries: (count: number) => count === 1 ? "1 more series in the data" : count + " more series in the data",
  showChartData: "Show chart data",
  hideChartData: "Hide chart data",
  previous: "Previous",
  next: "Next",
  image: "Image",
  audio: "Audio",
  video: "Video",
  unavailableMedia: "Media preview unavailable.",
  failedMedia: "Media could not be loaded.",
  funnelConversion: (value: string) => value + " of previous stage",
  gauge: "Gauge",
  share: "Share",
  shareFailed: "Couldn’t share",
  sendFailed: "That didn’t go through.",
};

export type NativeCardLabels = typeof english;

const traditionalChinese: NativeCardLabels = {
  invalid: "這張卡片含有無效的資料。",
  failed: "無法顯示這張卡片。",
  expired: "這張卡片已失效。",
  unsupported: "這裡暫時無法顯示這類卡片。",
  noChartData: "沒有可顯示的圖表資料。",
  rightAxis: "右軸",
  candleSummary: "開盤、最高、最低與收盤價",
  open: "開盤",
  high: "最高",
  low: "最低",
  close: "收盤",
  volume: "成交量",
  additionalSeries: count => "資料中還有 " + count + " 組數列",
  showChartData: "顯示圖表資料",
  hideChartData: "隱藏圖表資料",
  previous: "上一頁",
  next: "下一頁",
  image: "圖片",
  audio: "音訊",
  video: "影片",
  unavailableMedia: "無法預覽媒體。",
  failedMedia: "無法載入媒體。",
  funnelConversion: value => "為上一階段的 " + value,
  gauge: "量表",
  share: "分享",
  shareFailed: "分享失敗",
  sendFailed: "沒有成功。",
};

export function nativeCardLabels(locale?: string): NativeCardLabels {
  const parts = locale?.trim().toLowerCase().split(/[-_]/);
  if (parts?.[0] !== "zh" || parts.includes("hans")) return english;
  return parts.length === 1 || ["hant", "tw", "hk", "mo"].some(tag => parts.includes(tag))
    ? traditionalChinese : english;
}
