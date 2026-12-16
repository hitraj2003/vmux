import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

let selected: EditorView | null = null;

/** Register existing editors; code insertion targets the last editor the user focused. */
export function registerChatCodeEditor(view: EditorView) {
  const focus = () => { selected = view; };
  view.contentDOM.addEventListener("focusin", focus);
  return () => {
    view.contentDOM.removeEventListener("focusin", focus);
    if (selected === view) selected = null;
  };
}

export function insertChatCode(code: string) {
  const view = selected;
  if (!view || !view.dom.isConnected) throw new Error("Select a text editor first.");
  if (view.state.facet(EditorState.readOnly) || !view.state.facet(EditorView.editable)) throw new Error("Selected editor is read-only.");
  view.dispatch(view.state.update(view.state.replaceSelection(code), { userEvent: "input.paste", scrollIntoView: true }));
  view.focus();
}
