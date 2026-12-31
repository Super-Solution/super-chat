// The agent's Markdown as native views. The text goes through the same renderer as the web, so headings, lists, tables,
// code, links and card references mean the same thing on a phone.

import { createContext, memo, useContext, useMemo, type ReactNode } from "react";
import { Image, Linking, Platform, Pressable, ScrollView, Text, View, type TextStyle } from "react-native";
import { enLabels, newMarkdownStream, renderMarkdownBlocks, renderMarkdown, safeHref, type Labels, type MarkdownOptions } from "@supersolutions/super-chat-ui-core";
import { findTag, parseHtmlTree, textOf, type HtmlElement, type HtmlNode } from "./html.js";
import { useChatTheme, type ChatTheme } from "./theme.js";

export type MarkdownProps = {
  text: string;
  theme: ChatTheme;
  /** The text is still arriving: unfinished marks are held back. */
  streaming?: boolean;
  options?: MarkdownOptions;
  labels?: Labels;
  /** Put words on the clipboard. Given, code blocks get a Copy button. */
  onCopy?: (text: string) => void;
  /** A `ref:` link was pressed, for example `ref:chart?range=1M`. */
  onRef?: (href: string) => void;
};

/** What Markdown anywhere under a chat can do: set once by the thread, or by your own provider. */
export const MarkdownActions = createContext<Pick<MarkdownProps, "onCopy" | "onRef" | "options" | "labels">>({});

const MONO = Platform.OS === "ios" ? "Menlo" : "monospace";
const BODY: TextStyle = { fontSize: 16, lineHeight: 23 };
const HEADINGS: Record<string, TextStyle> = { h1: { fontSize: 22, lineHeight: 29 }, h2: { fontSize: 20, lineHeight: 27 }, h3: { fontSize: 18, lineHeight: 25 }, h4: BODY, h5: BODY, h6: BODY };
const INLINE = new Set(["strong", "em", "del", "code", "a", "br", "span", "img", "input", "label", "sup", "sub"]);
const SKIPPED = new Set(["button", "svg"]);

const isInline = (node: HtmlNode) => typeof node === "string" || INLINE.has(node.tag);

type Draw = Pick<MarkdownProps, "theme" | "onCopy" | "onRef"> & { labels: Labels };

function inline(nodes: HtmlNode[], draw: Draw): ReactNode[] {
  return nodes.map((node, index) => {
    if (typeof node === "string") return node;
    const inner = inline(node.children, draw);
    switch (node.tag) {
      case "strong":
        return <Text key={index} style={{ fontWeight: "700" }}>{inner}</Text>;
      case "em":
        return <Text key={index} style={{ fontStyle: "italic" }}>{inner}</Text>;
      case "del":
        return <Text key={index} style={{ textDecorationLine: "line-through" }}>{inner}</Text>;
      case "code":
        return <Text key={index} style={{ fontFamily: MONO, backgroundColor: draw.theme.userMessage }}>{inner}</Text>;
      case "br":
        return "\n";
      case "input":
        return "checked" in node.attrs ? "☑ " : "☐ ";
      case "a": {
        const href = safeHref(node.attrs.href ?? "");
        return <Text key={index} accessibilityRole="link" style={{ color: draw.theme.accent, textDecorationLine: "underline" }}
          onPress={href ? () => void Linking.openURL(href).catch(() => {}) : undefined}>{inner}</Text>;
      }
      case "span": {
        const ref = node.attrs["data-ref"];
        return ref && draw.onRef
          ? <Text key={index} accessibilityRole="link" style={{ color: draw.theme.accent }} onPress={() => draw.onRef!(ref)}>{inner}</Text>
          : <Text key={index}>{inner}</Text>;
      }
      case "img":
        return node.attrs.alt ?? "";
      default:
        return <Text key={index}>{inner}</Text>;
    }
  });
}

/** Runs of inline nodes become one Text; blocks become their own views. */
function blocks(nodes: HtmlNode[], draw: Draw, style?: TextStyle): ReactNode[] {
  const out: ReactNode[] = [];
  let run: HtmlNode[] = [];
  const flush = () => {
    if (run.some((node) => (typeof node === "string" ? node.trim() : true))) {
      out.push(<Text key={`t${out.length}`} selectable style={[BODY, { color: draw.theme.text }, style]}>{inline(run, draw)}</Text>);
    }
    run = [];
  };
  for (const node of nodes) {
    if (isInline(node) && !(typeof node !== "string" && node.tag === "img")) run.push(node);
    else {
      flush();
      const element = node as HtmlElement;
      if (!SKIPPED.has(element.tag)) out.push(block(element, draw, `b${out.length}`, style));
    }
  }
  flush();
  return out;
}

function block(node: HtmlElement, draw: Draw, key: string, style?: TextStyle): ReactNode {
  const { theme } = draw;
  if (node.tag in HEADINGS) {
    return <Text key={key} selectable accessibilityRole="header" style={[{ color: theme.text, fontWeight: "700" }, HEADINGS[node.tag]]}>{inline(node.children, draw)}</Text>;
  }
  if (node.tag === "img") {
    const src = safeHref(node.attrs.src ?? "");
    return src ? <Image key={key} source={{ uri: src }} accessibilityLabel={node.attrs.alt} resizeMode="contain" style={{ width: "100%", aspectRatio: 16 / 9 }} /> : null;
  }
  if (node.tag === "hr") return <View key={key} style={{ height: 1, backgroundColor: theme.border }} />;
  if (node.tag === "pre") return <CodeText key={key} node={node} draw={draw} />;
  if (node.tag === "blockquote") {
    return <View key={key} style={{ borderLeftWidth: 3, borderColor: theme.border, paddingLeft: 10, gap: 8 }}>{blocks(node.children, draw, { color: theme.muted })}</View>;
  }
  if (node.tag === "ul" || node.tag === "ol") {
    const start = Number(node.attrs.start ?? 1);
    return <View key={key} style={{ gap: 4 }}>
      {node.children.filter((child): child is HtmlElement => typeof child !== "string").map((item, index) => {
        const task = (item.attrs.class ?? "").includes("sc-md-task");
        return <View key={index} style={{ flexDirection: "row", gap: 8 }}>
          {task ? null : <Text style={[BODY, { color: theme.muted, minWidth: 16 }]}>{node.tag === "ol" ? `${start + index}.` : "•"}</Text>}
          <View style={{ flex: 1, gap: 4 }}>{blocks(item.children, draw, style)}</View>
        </View>;
      })}
    </View>;
  }
  if (node.tag === "table") return <Table key={key} node={node} draw={draw} />;
  if ((node.attrs.class ?? "").includes("sc-mdcode")) {
    const pre = findTag(node, "pre");
    return pre ? <CodeText key={key} node={pre} draw={draw} language={textOf(findTag(node, "span") ?? "")} /> : null;
  }
  return <View key={key} style={{ gap: 8 }}>{blocks(node.children, draw, style)}</View>;
}

function CodeText({ node, draw, language }: { node: HtmlElement; draw: Draw; language?: string }) {
  return <Code code={textOf(findTag(node, "code") ?? node).replace(/\n$/, "")} language={language} draw={draw} />;
}

/** A block of code: scrolls sideways, with a Copy button when `onCopy` is given. */
export function CodeBlock({ code, language, theme: given, labels, onCopy }: { code: string; language?: string; theme?: ChatTheme; labels?: Labels; onCopy?: (code: string) => void }) {
  const around = useContext(MarkdownActions);
  const theme = useChatTheme(given);
  return <Code code={code} language={language} draw={{ theme, labels: labels ?? around.labels ?? enLabels, onCopy: onCopy ?? around.onCopy }} />;
}

/** Markdown that is still arriving: only the unfinished block is parsed again. */
export function StreamingText({ text, streaming = true, theme }: { text: string; streaming?: boolean; theme?: ChatTheme }) {
  return <Markdown text={text} streaming={streaming} theme={useChatTheme(theme)} />;
}

function Code({ code, language, draw }: { code: string; language?: string; draw: Draw }) {
  const { theme, labels, onCopy } = draw;
  return <View style={{ borderWidth: 1, borderColor: theme.border, borderRadius: 8 }}>
    {language || onCopy ? <View style={{ flexDirection: "row", justifyContent: "space-between", paddingHorizontal: 10, paddingTop: 6 }}>
      <Text style={{ color: theme.muted, fontSize: 12 }}>{language}</Text>
      {onCopy ? <Pressable accessibilityRole="button" accessibilityLabel={labels.copyCode} onPress={() => onCopy(code)} hitSlop={12}>
        <Text style={{ color: theme.accent, fontSize: 12 }}>{labels.copy}</Text>
      </Pressable> : null}
    </View> : null}
    <ScrollView horizontal contentContainerStyle={{ padding: 10 }}>
      <Text selectable style={{ fontFamily: MONO, fontSize: 13, lineHeight: 19, color: theme.text }}>{code}</Text>
    </ScrollView>
  </View>;
}

function rowsOf(node: HtmlElement): HtmlElement[] {
  return node.children.flatMap((child) => (typeof child === "string" ? [] : child.tag === "tr" ? [child] : rowsOf(child)));
}

function Table({ node, draw }: { node: HtmlElement; draw: Draw }) {
  return <ScrollView horizontal>
    <View>
      {rowsOf(node).map((row, index) => <View key={index} style={{ flexDirection: "row", borderTopWidth: index ? 1 : 0, borderColor: draw.theme.border }}>
        {row.children.filter((cell): cell is HtmlElement => typeof cell !== "string").map((cell, column) => <View key={column} style={{ width: 140, padding: 6 }}>
          {blocks(cell.children, draw, cell.tag === "th" ? { fontWeight: "700" } : undefined)}
        </View>)}
      </View>)}
    </View>
  </ScrollView>;
}

/** Markdown as native text and views. */
export const Markdown = memo(function Markdown(props: MarkdownProps) {
  const around = useContext(MarkdownActions);
  const { text, theme, streaming = false, options = around.options, labels = around.labels ?? enLabels, onCopy = around.onCopy, onRef = around.onRef } = props;
  const stream = useMemo(newMarkdownStream, []);
  const tree = useMemo(
    () => parseHtmlTree(streaming ? renderMarkdownBlocks(text, stream, options).join("") : renderMarkdown(text, options)),
    [text, streaming, options, stream],
  );
  return <View style={{ gap: 8 }}>{blocks(tree, { theme, labels, onCopy, onRef })}</View>;
});
