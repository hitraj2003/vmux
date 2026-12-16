import { EditorView } from "@codemirror/view";
import { isolateHistory } from "@codemirror/commands";
import { useEffect, useRef, type ComponentProps } from "react";
import CodeEditor from "../code-editor";

/** Apply preview edits to the existing editor so its selection and undo history survive. */
export default function SyncedEditor(props: ComponentProps<typeof CodeEditor>) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = host.current?.querySelector<HTMLElement>(".cm-editor");
    const view = element && EditorView.findFromDOM(element);
    if (!view) return;
    const current = view.state.doc.toString();
    if (current === props.text) return;
    let from = 0, oldEnd = current.length, newEnd = props.text.length;
    while (from < oldEnd && from < newEnd && current[from] === props.text[from]) from++;
    while (oldEnd > from && newEnd > from && current[oldEnd - 1] === props.text[newEnd - 1]) { oldEnd--; newEnd--; }
    view.dispatch({ changes: { from, to: oldEnd, insert: props.text.slice(from, newEnd) }, annotations: isolateHistory.of("full") });
  }, [props.text]);
  return <div ref={host} className="flex min-h-0 min-w-0 flex-1"><CodeEditor {...props} /></div>;
}
