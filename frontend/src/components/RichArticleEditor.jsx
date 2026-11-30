import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Crepe } from "@milkdown/crepe";
import { imageBlockSchema } from "@milkdown/kit/component/image-block";
import { toggleLinkCommand } from "@milkdown/kit/component/link-tooltip";
import { commandsCtx, editorViewCtx, serializerCtx } from "@milkdown/kit/core";
import { uploadConfig } from "@milkdown/kit/plugin/upload";
import {
  addBlockTypeCommand, blockquoteSchema, bulletListSchema, codeBlockSchema,
  headingSchema, listItemSchema, orderedListSchema, paragraphSchema,
  setBlockTypeCommand, toggleEmphasisCommand, toggleInlineCodeCommand,
  toggleStrongCommand, wrapInBlockTypeCommand,
} from "@milkdown/kit/preset/commonmark";
import { createTable } from "@milkdown/kit/preset/gfm";
import { Decoration } from "@milkdown/kit/prose/view";
import { Bold, Code, CodeXml, Image, Italic, Link2, List, ListChecks, ListOrdered, Quote, Sigma, Table2 } from "lucide-react";
import { sameMarkdownContent, splitArticleMarkdown } from "@/lib/article-markdown";

import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import "./rich-article-editor.css";

const formatting = [
  { label: "粗体", Icon: Bold, command: toggleStrongCommand },
  { label: "斜体", Icon: Italic, command: toggleEmphasisCommand },
  { label: "行内代码", Icon: Code, command: toggleInlineCodeCommand },
  { label: "插入链接", Icon: Link2, command: toggleLinkCommand },
];

const blocks = [
  { label: "无序列表", Icon: List, command: wrapInBlockTypeCommand, schema: bulletListSchema },
  { label: "有序列表", Icon: ListOrdered, command: wrapInBlockTypeCommand, schema: orderedListSchema },
  { label: "任务列表", Icon: ListChecks, command: wrapInBlockTypeCommand, schema: listItemSchema, attrs: { checked: false } },
  { label: "引用", Icon: Quote, command: wrapInBlockTypeCommand, schema: blockquoteSchema },
  { label: "插入图片", Icon: Image, command: addBlockTypeCommand, schema: imageBlockSchema },
  { label: "代码块", Icon: CodeXml, command: setBlockTypeCommand, schema: codeBlockSchema },
  { label: "公式块", Icon: Sigma, command: addBlockTypeCommand, schema: codeBlockSchema, attrs: { language: "LaTeX" } },
];

function readBody(crepe) {
  return crepe.editor.action((ctx) => {
    const { state } = ctx.get(editorViewCtx);
    const pending = [];
    state.doc.descendants((node, position) => {
      if (node.type.name === "image-block" && !node.attrs.src) {
        pending.push([position, position + node.nodeSize]);
      }
    });

    // An unfinished image picker is visible in the editor but belongs outside the draft.
    const transaction = state.tr;
    for (const [from, to] of pending.reverse()) transaction.delete(from, to);
    return ctx.get(serializerCtx)(transaction.doc);
  });
}

function EditorToolbar({ run, readonly }) {
  return (
    <div role="group" aria-label="正文排版" className="mb-3 flex flex-wrap items-center gap-1 rounded-xl border border-line bg-paper px-2 py-1.5">
      <select aria-label="段落样式" defaultValue="" disabled={readonly}
        className="mr-1 max-w-28 rounded-lg border border-line bg-paper-raised px-2 py-1 text-xs"
        onChange={(event) => {
          const level = Number(event.target.value);
          run(setBlockTypeCommand, (ctx) => ({
            nodeType: (level ? headingSchema : paragraphSchema).type(ctx),
            attrs: level ? { level } : undefined,
          }));
          event.target.value = "";
        }}>
        <option value="" disabled>段落样式</option>
        <option value="0">正文</option>
        {[1, 2, 3, 4, 5, 6].map((level) => <option key={level} value={level}>标题 {level}</option>)}
      </select>
      {[...formatting, ...blocks, { label: "插入表格", Icon: Table2, command: addBlockTypeCommand }].map((item) => {
        const { label, Icon, command, schema, attrs } = item;
        return (
          <button key={label} type="button" aria-label={label} title={label} disabled={readonly}
            className="rounded-lg p-2 text-ink-soft hover:bg-paper-raised hover:text-clay-dark disabled:opacity-40"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => run(command, (ctx) => {
              if (schema) return { nodeType: schema.type(ctx), attrs };
              if (command === addBlockTypeCommand) return { nodeType: createTable(ctx, 3, 3) };
            })}>
            <Icon size={16} aria-hidden="true" />
          </button>
        );
      })}
    </div>
  );
}

export default function RichArticleEditor({ value, readRef, readonly, onChange, onIncompatible, uploadImage, resolveImage }) {
  const mount = useRef(null);
  const instance = useRef(null);
  const [initialValue] = useState(value);
  const [ready, setReady] = useState(false);
  const onMarkdownChange = useEffectEvent((markdown) => onChange(markdown));
  const onRichError = useEffectEvent((message) => onIncompatible(message));
  const onUpload = useEffectEvent((file) => uploadImage(file));
  const getImageUrl = useEffectEvent((src) => resolveImage(src));

  useEffect(() => {
    const host = mount.current;
    const root = document.createElement("div");
    host.append(root);
    const { header, body } = splitArticleMarkdown(initialValue);
    let cancelled = false;
    let created = false;
    let read = null;

    const crepe = new Crepe({
      root,
      defaultValue: body,
      featureConfigs: {
        [Crepe.Feature.Placeholder]: { text: "开始写正文，也可以粘贴或拖入图片…" },
        [Crepe.Feature.ImageBlock]: {
          onUpload,
          proxyDomURL: getImageUrl,
          inlineUploadButton: "上传图片",
          inlineUploadPlaceholderText: "或粘贴图片链接",
          blockUploadButton: "上传图片",
          blockUploadPlaceholderText: "或粘贴图片链接",
          blockCaptionPlaceholderText: "图片说明",
          blockConfirmButton: "插入",
        },
        [Crepe.Feature.BlockEdit]: {
          textGroup: { label: "正文", text: { label: "段落" }, quote: { label: "引用" }, divider: { label: "分隔线" } },
          listGroup: { label: "列表", bulletList: { label: "无序列表" }, orderedList: { label: "有序列表" }, taskList: { label: "任务列表" } },
          advancedGroup: { label: "插入", image: { label: "图片" }, codeBlock: { label: "代码块" }, table: { label: "表格" }, math: { label: "公式" } },
        },
      },
    });

    crepe.editor.config((ctx) => {
      ctx.update(uploadConfig.key, (config) => ({
        ...config,
        enableHtmlFileUploader: true,
        async uploader(files, schema) {
          const images = Array.from(files).filter((file) => file.type.startsWith("image/"));
          const uploads = await Promise.allSettled(images.map(async (file) => {
            const src = await onUpload(file);
            return schema.nodes["image-block"].createAndFill({ src, alt: file.name });
          }));
          return uploads.flatMap((upload) => upload.status === "fulfilled" && upload.value ? [upload.value] : []);
        },
        uploadWidgetFactory(position, spec) {
          const indicator = document.createElement("span");
          indicator.className = "article-image-upload";
          indicator.textContent = "正在上传图片…";
          indicator.setAttribute("role", "status");
          return Decoration.widget(position, indicator, spec);
        },
      }));
    });

    crepe.on((listener) => {
      listener.markdownUpdated(() => {
        if (!cancelled && read) onMarkdownChange(read());
      });
    });

    async function initialize() {
      try {
        await crepe.create();
        created = true;
        if (cancelled) {
          await crepe.destroy();
          return;
        }

        const baseline = readBody(crepe);
        if (!sameMarkdownContent(body, baseline)) {
          onRichError("这篇文章含有可视编辑器暂时无法完整保留的格式，已切换到源码模式。");
          return;
        }

        read = () => {
          const markdown = readBody(crepe);
          return markdown === baseline ? initialValue : header + markdown;
        };
        crepe.editor.action((ctx) => {
          ctx.get(editorViewCtx).setProps({ attributes: { role: "textbox", "aria-label": "文章正文", "aria-multiline": "true" } });
        });
        instance.current = crepe;
        readRef.current = read;
        setReady(true);
      } catch {
        if (!cancelled) onRichError("可视编辑器加载失败，已保留源码。");
      }
    }

    void initialize();
    return () => {
      cancelled = true;
      if (readRef.current === read) readRef.current = null;
      if (instance.current === crepe) instance.current = null;
      if (created) void crepe.destroy().catch(() => {});
      root.remove();
    };
  }, [initialValue, readRef]);

  useEffect(() => {
    if (ready) instance.current?.setReadonly(readonly);
  }, [ready, readonly]);

  function run(command, payload) {
    instance.current?.editor.action((ctx) => {
      ctx.get(editorViewCtx).focus();
      ctx.get(commandsCtx).call(command.key, payload(ctx));
    });
  }

  return (
    <div className="article-rich-editor">
      {ready ? <EditorToolbar run={run} readonly={readonly} /> : (
        <p className="py-7 text-sm text-ink-soft" role="status">正在加载可视编辑器…</p>
      )}
      <div ref={mount} hidden={!ready} />
    </div>
  );
}
