import {
  BoxRenderable,
  InputRenderable,
  MarkdownRenderable,
  ScrollBoxRenderable,
  StyledText,
  SyntaxStyle,
  TextareaRenderable,
  TextRenderable,
  bold,
  fg,
  type CliRenderer,
  type KeyEvent,
  type TextChunk,
} from "@opentui/core";
import { theme } from "../mux/theme.ts";
import { styled, type Part } from "../ui/styled.ts";
import { FormController, takesNotes, type FormResult, type Focusable } from "./controller.ts";
import { isEditing, keyHints, keyToAction, type EditorPosition, type EscapeMeans } from "./keys.ts";
import { fitImage, imageIdColor, newImageId, placeholderLines, readImage, terminalImageOutput, uploadCommands, type ImageBox, type ImageOutput } from "./image.ts";
import type { ChoiceElement, ConfirmElement, Element, ImageElement, NumberElement, SlidesElement, TextElement } from "./schema.ts";

const palette = {
  accent: theme.accent,
  muted: theme.muted,
  error: theme.error,
  selected: theme.ok,
};

type Editor = InputRenderable | TextareaRenderable;

interface ElementView {
  readonly root: BoxRenderable;
  sync(): void;
  flush(): void;
  editorFor(focusable: Focusable): Editor | undefined;
  editors(): Editor[];
}

export function runForm(renderer: CliRenderer, controller: FormController, images: ImageOutput = terminalImageOutput()): Promise<FormResult> {
  return new Promise((resolve) => {
    const view = new FormView(renderer, controller, images, resolve);
    view.sync();
  });
}

class FormView {
  private readonly views: Map<Element, ElementView>;
  private readonly scroll: ScrollBoxRenderable;
  private readonly submit: TextRenderable;
  private readonly defer: TextRenderable;
  private readonly deferReason: InputRenderable;
  private readonly hints: TextRenderable;
  private finished = false;

  constructor(
    private readonly renderer: CliRenderer,
    private readonly controller: FormController,
    private readonly images: ImageOutput,
    private readonly resolve: (result: FormResult) => void,
  ) {
    const frame = new BoxRenderable(renderer, {
      backgroundColor: theme.raised,
      flexDirection: "column",
      width: "100%",
      height: "100%",
      paddingLeft: 1,
      paddingRight: 1,
    });
    frame.add(new TextRenderable(renderer, { content: styled([bold(fg(theme.text)(controller.spec.title))]), height: 1, flexShrink: 0, wrapMode: "none", marginBottom: 1 }));
    this.scroll = new ScrollBoxRenderable(renderer, { flexGrow: 1, contentOptions: { flexDirection: "column", gap: 1 } });
    if (controller.spec.description) {
      this.scroll.add(new TextRenderable(renderer, { content: controller.spec.description, fg: palette.muted }));
    }
    this.views = new Map(controller.spec.elements.map((element) => [element, this.createView(element)]));
    for (const view of this.views.values()) this.scroll.add(view.root);
    const actions = new BoxRenderable(renderer, { flexDirection: "row", gap: 2 });
    this.submit = new TextRenderable(renderer, { id: "submit" });
    this.defer = new TextRenderable(renderer, { id: "defer", visible: Boolean(controller.spec.deferrable) });
    actions.add(this.submit);
    actions.add(this.defer);
    this.scroll.add(actions);
    this.deferReason = new InputRenderable(renderer, {
      id: "defer-reason",
      placeholder: "Why not now? (optional)",
      focusedBackgroundColor: theme.surface2,
      visible: false,
      onContentChange: () => controller.dispatch({ type: "setDeferReason", value: this.deferReason.plainText }),
    });
    this.scroll.add(this.deferReason);
    this.hints = new TextRenderable(renderer, { fg: palette.muted, flexShrink: 0 });
    for (const box of [this.scroll.content, this.scroll.viewport]) {
      const recalculate = box.onSizeChange;
      box.onSizeChange = () => {
        recalculate?.call(box);
        this.syncHints();
      };
    }
    frame.add(this.scroll);
    frame.add(this.hints);
    renderer.root.add(frame);
    renderer.keyInput.on("keypress", this.onKey);
    renderer.on("focused_renderable", this.onFocusedRenderable);
    controller.onChange = () => this.sync();
  }

  sync(): void {
    const visible = new Set(this.controller.visibleElements());
    for (const [element, view] of this.views) {
      view.root.visible = visible.has(element);
      if (visible.has(element)) view.sync();
    }
    this.syncSubmit();
    this.syncFocus();
    this.syncHints();
    if (this.controller.result) this.finish(this.controller.result);
  }

  private readonly changed = (): void => {
    this.sync();
    this.scrollToFocus();
  };

  private readonly syncHints = (): void => {
    this.hints.content = renderHints(this.controller.focused(), this.overflows(), this.controller.escape);
  };

  private readonly onKey = (key: KeyEvent): void => {
    const focused = this.controller.focused();
    const action = keyToAction(key, focused, editorPosition(this.editorFor(focused)), this.controller.escape);
    if (!action) return this.page(key);
    key.preventDefault();
    this.flushEditors();
    this.controller.dispatch(action);
    this.sync();
    this.scrollToFocus();
  };

  private readonly onFocusedRenderable = (renderable: unknown): void => {
    if (!renderable) return;
    const focusable = this.controller.focusables().find((candidate) => isEditing(candidate) && this.editorFor(candidate) === renderable);
    if (focusable && this.controller.isFocused(focusable)) return;
    this.flushEditors();
    if (focusable) this.controller.dispatch({ type: "focus", focusable });
    this.sync();
    this.scrollToFocus();
  };

  private flushEditors(): void {
    for (const view of this.views.values()) view.flush();
    if (this.deferReason.plainText !== this.controller.deferReason) this.controller.dispatch({ type: "setDeferReason", value: this.deferReason.plainText });
  }

  private page(key: KeyEvent): void {
    const direction = key.name === "pageup" ? -1 : key.name === "pagedown" ? 1 : 0;
    if (direction === 0) return;
    key.preventDefault();
    this.scroll.scrollBy(direction * 0.8, "viewport");
  }

  private finish(result: FormResult): void {
    if (this.finished) return;
    this.finished = true;
    this.renderer.keyInput.off("keypress", this.onKey);
    this.renderer.off("focused_renderable", this.onFocusedRenderable);
    this.resolve(result);
  }

  private syncSubmit(): void {
    const focused = this.controller.focused().kind;
    syncButton(this.submit, this.controller.spec.submitLabel ?? "Submit", focused === "submit");
    syncButton(this.defer, "Not right now", focused === "defer" || focused === "deferReason");
    this.deferReason.visible = this.controller.deferring;
  }

  private syncFocus(): void {
    const focused = this.controller.focused();
    const editor = isEditing(focused) ? this.editorFor(focused) : undefined;
    for (const view of this.views.values()) {
      for (const candidate of view.editors()) if (candidate !== editor) candidate.blur();
    }
    if (editor !== this.deferReason) this.deferReason.blur();
    editor?.focus();
  }

  private scrollToFocus(): void {
    const focused = this.controller.focused();
    const id = "element" in focused ? elementRootId(focused.element.id) : focused.kind === "deferReason" ? "defer-reason" : focused.kind;
    this.scroll.scrollChildIntoView(id);
  }

  private overflows(): boolean {
    return this.scroll.scrollHeight > this.scroll.viewport.height;
  }

  private editorFor(focusable: Focusable): Editor | undefined {
    if (focusable.kind === "deferReason") return this.deferReason;
    if (!("element" in focusable)) return undefined;
    return this.views.get(focusable.element)?.editorFor(focusable);
  }

  private createView(element: Element): ElementView {
    switch (element.type) {
      case "note":
        return new NoteView(this.renderer, element.text);
      case "markdown":
        return new MarkdownView(this.renderer, element.text);
      case "image":
        return new ImageView(this.renderer, element, this.images);
      case "slides":
        return new SlidesView(this.renderer, this.controller, element, this.images, this.changed);
      case "text":
        return new TextView(this.renderer, this.controller, element, this.changed);
      case "confirm":
        return new ConfirmView(this.renderer, this.controller, element, this.changed);
      case "number":
        return new NumberView(this.renderer, this.controller, element, this.changed);
      case "choice":
        return new ChoiceView(this.renderer, this.controller, element, this.changed);
    }
  }
}

function syncButton(button: TextRenderable, text: string, focused: boolean): void {
  const label = ` ${text} `;
  button.content = styled([focused ? bold(fg(theme.background)(label)) : fg(palette.accent)(`[${label}]`)]);
  button.bg = focused ? palette.accent : undefined;
}

function editorPosition(editor: Editor | undefined): EditorPosition | undefined {
  if (!editor) return undefined;
  const text = editor.plainText;
  const offset = editor.cursorOffset;
  return { onFirstLine: !text.slice(0, offset).includes("\n"), onLastLine: !text.slice(offset).includes("\n") };
}

function elementRootId(id: string): string {
  return `element-${id}`;
}

function renderHints(focused: Focusable, overflows: boolean, escape: EscapeMeans): StyledText {
  const chunks: Part[] = [];
  const scrolling = overflows ? [{ keys: "PgUp/PgDn", action: "scroll" }] : [];
  [...keyHints(focused, escape), ...scrolling].forEach((hint, index) => {
    if (index > 0) chunks.push("  ");
    chunks.push(fg(theme.text)(hint.keys), fg(palette.muted)(` ${hint.action}`));
  });
  return styled(chunks);
}

class NoteView implements ElementView {
  readonly root: BoxRenderable;

  constructor(renderer: CliRenderer, text: string) {
    this.root = new BoxRenderable(renderer, { flexDirection: "column" });
    this.root.add(new TextRenderable(renderer, { content: text }));
  }

  sync(): void {}

  flush(): void {}

  editorFor(): undefined {
    return undefined;
  }

  editors(): Editor[] {
    return [];
  }
}

class MarkdownView implements ElementView {
  readonly root: BoxRenderable;

  constructor(renderer: CliRenderer, text: string) {
    this.root = new BoxRenderable(renderer, { flexDirection: "column" });
    this.root.add(new MarkdownRenderable(renderer, { content: text, syntaxStyle: markdownStyle(renderer), tableOptions: { widthMode: "content", cellPaddingX: 1 } }));
  }

  sync(): void {}

  flush(): void {}

  editorFor(): undefined {
    return undefined;
  }

  editors(): Editor[] {
    return [];
  }
}

const imageMargin = { cols: 5, rows: 8 };

class ImageView implements ElementView {
  readonly root: BoxRenderable;

  constructor(renderer: CliRenderer, element: ImageElement, images: ImageOutput) {
    this.root = new BoxRenderable(renderer, { flexDirection: "column" });
    const caption = element.caption ? fg(palette.muted)(element.caption) : undefined;
    const handled = images.enabled && this.showImage(renderer, element, images);
    if (handled) {
      if (caption) this.root.add(new TextRenderable(renderer, { content: styled([caption]) }));
      return;
    }
    const label: Part[] = [fg(palette.muted)("[image] "), ...(caption ? [caption, fg(palette.muted)(" · ")] : []), fg(palette.muted)(element.path)];
    this.root.add(new TextRenderable(renderer, { content: styled(label) }));
  }

  private showImage(renderer: CliRenderer, element: ImageElement, images: ImageOutput): boolean {
    const sent = sendImage(element.path, renderer.width - imageMargin.cols, renderer.height - imageMargin.rows, images);
    if ("error" in sent) {
      this.root.add(new TextRenderable(renderer, { content: sent.error, fg: palette.error }));
      return true;
    }
    this.root.add(new TextRenderable(renderer, { content: placeholderLines(sent.box).join("\n"), fg: imageIdColor(sent.id), wrapMode: "none", height: sent.box.rows, flexShrink: 0 }));
    return true;
  }

  sync(): void {}

  flush(): void {}

  editorFor(): undefined {
    return undefined;
  }

  editors(): Editor[] {
    return [];
  }
}

const slidesMargin = { cols: 5, rows: 12 };

class SlidesView implements ElementView {
  readonly root: BoxRenderable;
  private readonly note: InputRenderable | undefined;
  private readonly label: TextRenderable;
  private readonly picture: TextRenderable;
  private readonly message: TextRenderable;
  private readonly counter: TextRenderable;
  private readonly sent = new Map<number, SentImage>();
  private shown: number | undefined;

  constructor(
    private readonly renderer: CliRenderer,
    private readonly controller: FormController,
    private readonly element: SlidesElement,
    private readonly images: ImageOutput,
    changed: () => void,
  ) {
    this.root = new BoxRenderable(renderer, { id: elementRootId(element.id), flexDirection: "column" });
    this.label = new TextRenderable(renderer, {});
    this.picture = new TextRenderable(renderer, { wrapMode: "none", flexShrink: 0, visible: false });
    this.message = new TextRenderable(renderer, { marginLeft: 2, visible: false });
    this.counter = new TextRenderable(renderer, {});
    for (const part of [this.label, this.picture, this.message, this.counter]) this.root.add(part);
    if (takesNotes(element)) {
      this.note = new InputRenderable(renderer, {
        placeholder: "Note on this slide (optional)",
        marginLeft: 2,
        focusedBackgroundColor: theme.surface2,
        onContentChange: () => {
          if (this.note!.plainText === this.currentNote()) return;
          controller.dispatch({ type: "setNote", id: element.id, value: this.note!.plainText });
          changed();
        },
      });
      this.root.add(this.note);
    }
  }

  sync(): void {
    const focused = this.controller.isFocused({ kind: "input", element: this.element }) || this.controller.isFocused({ kind: "note", element: this.element });
    const label = this.element.label ?? "Slides";
    this.label.content = styled([focused ? fg(palette.accent)("› ") : "  ", focused ? bold(label) : label]);
    const { index } = this.controller.slides(this.element.id);
    if (index !== this.shown) this.show(index);
    const caption = this.element.slides[index]!.caption;
    this.counter.content = styled([fg(palette.muted)(`  ${index + 1}/${this.element.slides.length}`), ...(caption ? [fg(palette.muted)(" · "), caption] : [])]);
  }

  flush(): void {
    if (this.note && this.note.plainText !== this.currentNote()) this.controller.dispatch({ type: "setNote", id: this.element.id, value: this.note.plainText });
  }

  editorFor(focusable: Focusable): Editor | undefined {
    return focusable.kind === "note" ? this.note : undefined;
  }

  editors(): Editor[] {
    return this.note ? [this.note] : [];
  }

  private currentNote(): string {
    const { index, notes } = this.controller.slides(this.element.id);
    return notes[index] ?? "";
  }

  private show(index: number): void {
    this.shown = index;
    const { path } = this.element.slides[index]!;
    const sent = this.images.enabled ? (this.sent.get(index) ?? sendImage(path, this.renderer.width - slidesMargin.cols, this.renderer.height - slidesMargin.rows, this.images)) : undefined;
    if (sent) this.sent.set(index, sent);
    if (sent && "box" in sent) {
      this.picture.content = styled([fg(imageIdColor(sent.id))(placeholderLines(sent.box).join("\n"))]);
      this.picture.height = sent.box.rows;
    }
    this.picture.visible = sent !== undefined && "box" in sent;
    this.message.content = sent && "error" in sent ? styled([fg(palette.error)(sent.error)]) : styled([fg(palette.muted)(`[image] ${path}`)]);
    this.message.visible = !this.picture.visible;
    if (this.note && this.note.plainText !== this.currentNote()) this.note.value = this.currentNote();
  }
}

type SentImage = { id: number; box: ImageBox } | { error: string };

function sendImage(path: string, maxCols: number, maxRows: number, images: ImageOutput): SentImage {
  let image;
  try {
    image = readImage(path);
  } catch (error) {
    return { error: `Could not show ${path}: ${(error as Error).message}` };
  }
  const box = fitImage(image.info.width, image.info.height, maxCols, maxRows);
  const id = newImageId();
  images.write(uploadCommands(id, image, box));
  return { id, box };
}

export function markdownStyle(renderer: CliRenderer): SyntaxStyle {
  return SyntaxStyle.fromStyles(
    {
      default: {},
      conceal: { fg: palette.muted },
      "markup.heading": { fg: palette.accent, bold: true },
      "markup.heading.1": { fg: theme.apps.quoll, bold: true, underline: true },
      "markup.heading.2": { fg: palette.accent, bold: true },
      "markup.heading.3": { fg: theme.syntax.keyword, bold: true },
      "markup.heading.4": { fg: theme.syntax.keyword },
      "markup.heading.5": { fg: palette.muted, bold: true },
      "markup.heading.6": { fg: palette.muted },
      "markup.strong": { bold: true },
      "markup.italic": { italic: true },
      "markup.strikethrough": { dim: true },
      "markup.raw": { fg: theme.apps.quoll },
      "markup.link": { fg: palette.accent, underline: true },
      "markup.link.label": { fg: palette.accent },
      "markup.link.url": { fg: palette.muted, underline: true },
      "markup.list": { fg: palette.selected },
      "markup.quote": { fg: palette.muted, italic: true },
      keyword: { fg: theme.syntax.keyword },
      string: { fg: theme.syntax.string },
      comment: { fg: theme.syntax.comment, italic: true },
      number: { fg: theme.syntax.number },
      function: { fg: theme.syntax.function },
      type: { fg: theme.syntax.type },
      operator: { fg: theme.syntax.operator },
      punctuation: { fg: theme.syntax.punctuation },
    },
    renderer.nativeScene,
  );
}

abstract class InputView implements ElementView {
  readonly root: BoxRenderable;
  private readonly label: TextRenderable;
  private readonly error: TextRenderable;

  constructor(
    protected readonly renderer: CliRenderer,
    protected readonly controller: FormController,
    protected readonly element: TextElement | ConfirmElement | NumberElement | ChoiceElement,
    protected readonly changed: () => void,
  ) {
    this.root = new BoxRenderable(renderer, { id: elementRootId(element.id), flexDirection: "column" });
    this.label = new TextRenderable(renderer, {});
    this.error = new TextRenderable(renderer, { fg: palette.error });
    this.root.add(this.label);
  }

  protected finishLayout(): void {
    this.root.add(this.error);
  }

  sync(): void {
    const focused = this.controller.isFocused({ kind: "input", element: this.element }) || this.isOtherFocused();
    this.label.content = styled([
      focused ? fg(palette.accent)("› ") : "  ",
      focused ? bold(this.element.label) : this.element.label,
    ]);
    const error = this.controller.errors.get(this.element.id);
    this.error.content = error ? `  ${error}` : "";
    this.error.visible = error !== undefined;
    this.syncBody(focused);
  }

  protected isOtherFocused(): boolean {
    return false;
  }

  flush(): void {}

  protected abstract syncBody(focused: boolean): void;

  editorFor(_focusable: Focusable): Editor | undefined {
    return undefined;
  }

  editors(): Editor[] {
    return [];
  }
}

class TextView extends InputView {
  readonly editor: Editor;

  constructor(renderer: CliRenderer, controller: FormController, element: TextElement, changed: () => void) {
    super(renderer, controller, element, changed);
    const options = {
      placeholder: element.placeholder ?? "Type your answer",
      marginLeft: 2,
      focusedBackgroundColor: theme.surface2,
      onContentChange: () => {
        controller.dispatch({ type: "setText", id: element.id, value: this.editor.plainText });
        changed();
      },
    };
    this.editor = element.multiline
      ? new TextareaRenderable(renderer, { ...options, initialValue: element.default ?? "", minHeight: 3, maxHeight: 10, wrapMode: "word" })
      : new InputRenderable(renderer, { ...options, value: element.default ?? "" });
    this.root.add(this.editor);
    this.finishLayout();
  }

  protected syncBody(): void {}

  override flush(): void {
    if (this.editor.plainText !== this.controller.text(this.element.id)) {
      this.controller.dispatch({ type: "setText", id: this.element.id, value: this.editor.plainText });
    }
  }

  override editorFor(): Editor {
    return this.editor;
  }

  override editors(): Editor[] {
    return [this.editor];
  }
}

class ConfirmView extends InputView {
  private readonly body = new TextRenderable(this.renderer, {});

  constructor(renderer: CliRenderer, controller: FormController, element: ConfirmElement, changed: () => void) {
    super(renderer, controller, element, changed);
    this.root.add(this.body);
    this.finishLayout();
  }

  protected syncBody(focused: boolean): void {
    const yes = this.controller.confirm(this.element.id);
    this.body.content = styled(["  ", ...option("Yes", yes, focused), "   ", ...option("No", !yes, focused)]);
  }
}

function option(label: string, chosen: boolean, focused: boolean): Part[] {
  const marker = chosen ? fg(palette.selected)("●") : fg(palette.muted)("○");
  const text = chosen && focused ? bold(label) : chosen ? label : fg(palette.muted)(label);
  return [marker, " ", text];
}

class NumberView extends InputView {
  private readonly body = new TextRenderable(this.renderer, {});

  constructor(renderer: CliRenderer, controller: FormController, protected override readonly element: NumberElement, changed: () => void) {
    super(renderer, controller, element, changed);
    this.root.add(this.body);
    this.finishLayout();
  }

  protected syncBody(focused: boolean): void {
    const value = this.controller.number(this.element.id);
    const arrows = focused ? fg(palette.accent) : fg(palette.muted);
    this.body.content = styled([
      "  ",
      arrows("◀ "),
      bold(String(value)),
      arrows(" ▶"),
      fg(palette.muted)(`   ${this.element.min}–${this.element.max}`),
    ]);
  }
}

class ChoiceView extends InputView {
  readonly other: InputRenderable;
  private readonly rows = new TextRenderable(this.renderer, {});

  constructor(renderer: CliRenderer, controller: FormController, protected override readonly element: ChoiceElement, changed: () => void) {
    super(renderer, controller, element, changed);
    this.other = new InputRenderable(renderer, {
      placeholder: "Type your answer",
      marginLeft: 6,
      focusedBackgroundColor: theme.surface2,
      onContentChange: () => {
        controller.dispatch({ type: "setOtherText", id: element.id, value: this.other.plainText });
        changed();
      },
    });
    this.root.add(this.rows);
    this.root.add(this.other);
    this.finishLayout();
  }

  protected override isOtherFocused(): boolean {
    return this.controller.isFocused({ kind: "other", element: this.element });
  }

  override flush(): void {
    if (this.other.plainText !== this.controller.choice(this.element.id).otherText) {
      this.controller.dispatch({ type: "setOtherText", id: this.element.id, value: this.other.plainText });
    }
  }

  protected syncBody(focused: boolean): void {
    const state = this.controller.choice(this.element.id);
    const lines: Part[] = [];
    this.controller.choiceRows(this.element).forEach((row, index) => {
      const chosen = row.isOther ? state.otherSelected : state.selected.has(row.option.value);
      const atCursor = focused && !this.isOtherFocused() && index === state.cursor;
      if (index > 0) lines.push("\n");
      lines.push(atCursor ? fg(palette.accent)("  › ") : "    ", marker(chosen, Boolean(this.element.multi)), " ");
      lines.push(atCursor ? bold(row.option.label) : row.option.label);
      if (row.option.description) lines.push("\n", fg(palette.muted)(`      ${row.option.description}`));
    });
    this.rows.content = styled(lines);
    this.other.visible = state.otherSelected;
  }

  override editorFor(focusable: Focusable): Editor | undefined {
    return focusable.kind === "other" ? this.other : undefined;
  }

  override editors(): Editor[] {
    return [this.other];
  }
}

function marker(chosen: boolean, multi: boolean): TextChunk {
  const glyph = multi ? (chosen ? "■" : "□") : chosen ? "●" : "○";
  return chosen ? fg(palette.selected)(glyph) : fg(palette.muted)(glyph);
}
