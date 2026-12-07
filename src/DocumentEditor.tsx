import type { Crepe } from '@milkdown/crepe';
import { editorViewCtx, editorViewOptionsCtx, serializerCtx } from '@milkdown/kit/core';
import type { Editor } from '@milkdown/kit/core';
import { Plugin } from '@milkdown/kit/prose/state';
import { $prose, replaceAll } from '@milkdown/kit/utils';
import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from 'react';

import { LatexBlockEditorPanel, useLatexBlockEditor } from './LatexBlockEditor';
import { insertLatexBlockInCtx } from './mathCommands';
import { markdownMathForMilkdown } from './mathMarkdown';
import { createMathReparseController } from './mathReparse';
import { createWritingInteractions } from './writingInteractions';
import { createWriterEditor, type CreateWriterEditorOptions } from './writer';

export type DocumentEditorHandle = {
  getEditor(): Editor | null;
  /** Commit an open formula panel and return the current document synchronously. */
  flush(): string;
  insertDisplayMath(): void;
};

export type DocumentEditorProps = {
  markdown: string;
  onChange(markdown: string): void;
  onReady?(editor: Editor): void;
  onError?(error: unknown): void;
  readOnly?: boolean;
  showToolbar?: boolean;
  configure?(editor: Crepe): void;
  editorOptions?: Pick<CreateWriterEditorOptions, 'headingOptions' | 'uploadImage' | 'extendTopBar'>;
  labels?: { math: string; mathEditor: string; done: string; inlineEditor: string; save: string; cancel: string };
  children?: ReactNode;
};

/** A file editing surface. No article title, publishing form, or workspace state. */
export const DocumentEditor = forwardRef<DocumentEditorHandle, DocumentEditorProps>(
  function DocumentEditor(props, ref) {
    const host = useRef<HTMLDivElement>(null);
    const current = useRef(props);
    current.current = props;
    const editorRef = useRef<Crepe | null>(null);
    const readOnlyRef = useRef(Boolean(props.readOnly));
    readOnlyRef.current = Boolean(props.readOnly);
    const markdownRef = useRef(props.markdown);
    const syncingRef = useRef(false);
    const [ready, setReady] = useState(false);
    const lifecycle = useRef<Promise<void>>(Promise.resolve());
    const skipNextMathReparseRef = useRef(false);
    const latex = useLatexBlockEditor({
      editorRef, readOnlyRef, skipNextMathReparseRef,
      normalizeMarkdown: value => value,
      onCommit: value => { markdownRef.current = value; current.current.onChange(value); },
    });
    const latexRef = useRef(latex);
    latexRef.current = latex;

    useImperativeHandle(ref, () => ({
      getEditor: () => editorRef.current?.editor ?? null,
      flush: () => {
        latexRef.current.closeEditor(true, false);
        return editorRef.current?.getMarkdown() ?? markdownRef.current;
      },
      insertDisplayMath: () => {
        if (!editorRef.current || readOnlyRef.current) return;
        latexRef.current.closeEditor();
        const pos = editorRef.current.editor.action(insertLatexBlockInCtx);
        if (pos !== false) window.requestAnimationFrame(() => latexRef.current.openEditorAtPos(pos));
      },
    }), []);

    useEffect(() => {
      const root = host.current;
      if (!root) return;
      let disposed = false;
      let started = false;
      const labels = current.current.labels;
      const editor = createWriterEditor({
        root,
        defaultValue: markdownMathForMilkdown(current.current.markdown),
        documentMode: true,
        showToolbar: current.current.showToolbar,
        headingOptions: current.current.editorOptions?.headingOptions ?? [
          { label: 'Paragraph', level: null },
          ...[1, 2, 3, 4, 5, 6].map(level => ({ label: `H${level}`, level })),
        ],
        ...current.current.editorOptions,
        mathLabel: labels?.math,
        openMath: ctx => {
          if (readOnlyRef.current) return;
          latexRef.current.closeEditor();
          const pos = insertLatexBlockInCtx(ctx);
          if (pos !== false) window.requestAnimationFrame(() => {
            if (!disposed) latexRef.current.openEditorAtPos(pos);
          });
        },
      });
      editorRef.current = editor;
      editor.editor.config(ctx => {
        ctx.update(editorViewOptionsCtx, previous => ({
          ...previous, editable: () => !readOnlyRef.current,
        }));
      }).use($prose(ctx => new Plugin({
        view: () => ({
          update(view, previous) {
            if (disposed || view.state.doc.eq(previous.doc)) return;
            const value = ctx.get(serializerCtx)(view.state.doc);
            markdownRef.current = value;
            current.current.onChange(value);
          },
        }),
      })));
      current.current.configure?.(editor);
      const math = createMathReparseController({ host: root, editorRef, markdownRef, syncingRef });
      const interactions = createWritingInteractions({
        host: root, editorRef, readOnlyRef,
        scheduleMathReparse: math.schedule,
        openLatexFromPointer: event => latexRef.current.openEditorFromPointer(event),
        openLatexFromFocus: event => latexRef.current.openEditorFromFocus(event),
        openLatexFromShortcut: (event, element) => latexRef.current.openEditorFromShortcut(event, element),
        openFocusedLatex: element => latexRef.current.openFocusedEditor(element),
        inlineMathLabels: labels ? {
          ariaLabel: labels.inlineEditor, save: labels.save, cancel: labels.cancel,
        } : undefined,
      });
      const created = lifecycle.current.then(async () => {
        if (disposed) return;
        root.replaceChildren();
        started = true;
        await editor.create();
        if (disposed) return;
        markdownRef.current = editor.getMarkdown();
        interactions.attach();
        setReady(true);
        current.current.onReady?.(editor.editor);
      }).catch(error => { if (!disposed) current.current.onError?.(error); });
      lifecycle.current = created;
      return () => {
        // Formula input is a separate CodeMirror buffer until committed.
        latexRef.current.closeEditor(true, false);
        disposed = true;
        math.clear();
        interactions.destroy();
        if (editorRef.current === editor) editorRef.current = null;
        // React StrictMode may dispose a view while Milkdown is still being
        // created. Wait before destroying it or mounting the next instance.
        lifecycle.current = created.then(() => started ? editor.destroy() : undefined)
          .then(() => undefined).catch(error => current.current.onError?.(error));
      };
    }, []);

    useEffect(() => {
      const editor = editorRef.current;
      if (!ready || !editor || props.markdown === markdownRef.current) return;
      markdownRef.current = props.markdown;
      editor.editor.action(replaceAll(markdownMathForMilkdown(props.markdown), true));
    }, [props.markdown, ready]);

    useEffect(() => {
      const editor = editorRef.current;
      if (!ready || !editor) return;
      // The function reads the ref, but ProseMirror must refresh contenteditable.
      editor.editor.action(ctx => ctx.get(editorViewCtx).setProps({ editable: () => !readOnlyRef.current }));
    }, [props.readOnly, ready]);

    const labels = props.labels;
    return <div className="rin-markdown-document">
      <div ref={host} className="milkdown-editor-host" />
      {latex.editor ? <LatexBlockEditorPanel
        editor={latex.editor}
        editorHandleRef={latex.editorHandleRef}
        ariaLabel={labels?.mathEditor ?? 'Edit formula'}
        doneLabel={labels?.done ?? 'Done'}
        onChange={latex.changeValue}
        onSubmit={latex.submitAndContinue}
      /> : null}
      {props.children}
    </div>;
  },
);
