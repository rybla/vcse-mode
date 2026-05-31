import * as vscode from 'vscode';
import * as path from 'path';
import {
  Term,
  Path,
  NodeSpan,
  EditAction,
  isValidTerm,
  getLinearPaths,
  prettyPrint,
  applyEdit,
  isValidPath,
  getNodeAtPath
} from './core';

export interface ExtensionState {
  sourceUri: vscode.Uri;
  projectionUri: vscode.Uri;
  program: Term;
  cursorPath: Path;
  renderedText: string;
  spans: NodeSpan[];
  history: { program: Term; cursorPath: Path }[];
  future: { program: Term; cursorPath: Path }[];
  clipboard?: Term | string;
}

const extensionStates = new Map<string, ExtensionState>();

const focusDecorationType = vscode.window.createTextEditorDecorationType({
  backgroundColor: 'rgba(100, 150, 250, 0.3)',
  border: '1px solid rgba(100, 150, 250, 0.6)',
  borderRadius: '3px'
});

let isUpdatingSelection = false;

function pathsEqual(p1: Path, p2: Path): boolean {
  if (p1.length !== p2.length) {return false;}
  return p1.every((step, i) => step === p2[i]);
}

class VCSEProjectionProvider implements vscode.TextDocumentContentProvider {
  private _onDidChange = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this._onDidChange.event;

  provideTextDocumentContent(uri: vscode.Uri): string {
    const state = extensionStates.get(uri.toString());
    if (!state) {
      return '// No active VCSE session for this file';
    }
    return state.renderedText;
  }

  update(uri: vscode.Uri) {
    this._onDidChange.fire(uri);
  }
}

function updateProjectionDocument(state: ExtensionState, provider: VCSEProjectionProvider) {
  const { text, spans } = prettyPrint(state.program);
  state.renderedText = text;
  state.spans = spans;
  provider.update(state.projectionUri);
}

function updateEditorDecorationsAndSelection(editor: vscode.TextEditor, state: ExtensionState) {
  const span = state.spans.find(s => pathsEqual(s.path, state.cursorPath));
  if (!span) {
    state.cursorPath = [];
    const rootSpan = state.spans.find(s => s.path.length === 0);
    if (!rootSpan) {return;}
    applySpanToEditor(editor, rootSpan);
    return;
  }
  applySpanToEditor(editor, span);
}

function applySpanToEditor(editor: vscode.TextEditor, span: NodeSpan) {
  const doc = editor.document;
  const startPos = doc.positionAt(span.start);
  const endPos = doc.positionAt(span.end);
  const range = new vscode.Range(startPos, endPos);

  editor.setDecorations(focusDecorationType, [range]);

  isUpdatingSelection = true;
  editor.selection = new vscode.Selection(startPos, startPos);
  isUpdatingSelection = false;

  editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
}

function updateActiveContext(editor: vscode.TextEditor | undefined) {
  const active = !!(editor && editor.document.uri.scheme === 'vcse-projection');
  vscode.commands.executeCommand('setContext', 'vcseModeActive', active);
}

export function activate(context: vscode.ExtensionContext) {
  const provider = new VCSEProjectionProvider();

  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider('vcse-projection', provider)
  );

  // Command: Enter VCSE Mode
  const enterDisposable = vscode.commands.registerCommand('vcse-mode.enter', async () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor || !editor.document.fileName.endsWith('.vcse')) {
      vscode.window.showErrorMessage('Active document is not a .vcse file.');
      return;
    }

    const sourceUri = editor.document.uri;
    const projectionUri = vscode.Uri.from({
      scheme: 'vcse-projection',
      path: sourceUri.path,
      query: `source=${encodeURIComponent(sourceUri.toString())}`
    });

    let state = extensionStates.get(projectionUri.toString());
    if (!state) {
      let program: Term;
      try {
        const text = editor.document.getText();
        const json = JSON.parse(text);
        if (!isValidTerm(json)) {
          throw new Error('JSON structure is not a valid Term AST');
        }
        program = json;
      } catch (err: any) {
        vscode.window.showErrorMessage(`Failed to parse .vcse file: ${err.message}`);
        return;
      }

      const { text, spans } = prettyPrint(program);
      state = {
        sourceUri,
        projectionUri,
        program,
        cursorPath: [],
        renderedText: text,
        spans,
        history: [],
        future: [],
        clipboard: undefined
      };
      extensionStates.set(projectionUri.toString(), state);
    }

    const doc = await vscode.workspace.openTextDocument(projectionUri);
    const projectionEditor = await vscode.window.showTextDocument(doc, {
      preview: false,
      viewColumn: vscode.ViewColumn.Beside
    });

    updateActiveContext(projectionEditor);
    updateEditorDecorationsAndSelection(projectionEditor, state);
  });

  // Command: Leave VCSE Mode
  const leaveDisposable = vscode.commands.registerCommand('vcse-mode.leave', async () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {return;}

    let projectionUriStr = '';
    if (editor.document.uri.scheme === 'vcse-projection') {
      projectionUriStr = editor.document.uri.toString();
    } else if (editor.document.fileName.endsWith('.vcse')) {
      const projectionUri = vscode.Uri.from({
        scheme: 'vcse-projection',
        path: editor.document.uri.path,
        query: `source=${encodeURIComponent(editor.document.uri.toString())}`
      });
      projectionUriStr = projectionUri.toString();
    }

    if (!projectionUriStr || !extensionStates.has(projectionUriStr)) {
      vscode.window.showInformationMessage('No active VCSE projection tab to leave.');
      return;
    }

    const state = extensionStates.get(projectionUriStr)!;
    extensionStates.delete(projectionUriStr);

    const visibleEditors = vscode.window.visibleTextEditors.filter(
      e => e.document.uri.toString() === state.projectionUri.toString()
    );

    for (const visibleEditor of visibleEditors) {
      await vscode.window.showTextDocument(visibleEditor.document, {
        preserveFocus: false,
        viewColumn: visibleEditor.viewColumn
      });
      await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    }

    vscode.commands.executeCommand('setContext', 'vcseModeActive', false);
    vscode.window.showInformationMessage('Left VCSE Mode.');
  });

  // Command: Save
  const saveDisposable = vscode.commands.registerCommand('vcse-mode.save', async () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.uri.scheme !== 'vcse-projection') {return;}

    const state = extensionStates.get(editor.document.uri.toString());
    if (!state) {return;}

    try {
      const content = JSON.stringify(state.program, null, 2);
      const writeData = Buffer.from(content, 'utf8');
      await vscode.workspace.fs.writeFile(state.sourceUri, writeData);
      vscode.window.showInformationMessage(`Saved VCSE program to ${path.basename(state.sourceUri.fsPath)}`);
    } catch (err: any) {
      vscode.window.showErrorMessage(`Failed to save VCSE file: ${err.message}`);
    }
  });

  // Command: Undo
  const undoDisposable = vscode.commands.registerCommand('vcse-mode.undo', () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.uri.scheme !== 'vcse-projection') {return;}

    const state = extensionStates.get(editor.document.uri.toString());
    if (!state || state.history.length === 0) {
      vscode.window.showInformationMessage('Nothing to undo.');
      return;
    }

    const prev = state.history.pop()!;
    state.future.push({ program: state.program, cursorPath: state.cursorPath });

    state.program = prev.program;
    state.cursorPath = prev.cursorPath;

    updateProjectionDocument(state, provider);

    setTimeout(() => {
      const activeEditor = vscode.window.visibleTextEditors.find(
        e => e.document.uri.toString() === state.projectionUri.toString()
      );
      if (activeEditor) {
        updateEditorDecorationsAndSelection(activeEditor, state);
      }
    }, 50);
  });

  // Command: Redo
  const redoDisposable = vscode.commands.registerCommand('vcse-mode.redo', () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.uri.scheme !== 'vcse-projection') {return;}

    const state = extensionStates.get(editor.document.uri.toString());
    if (!state || state.future.length === 0) {
      vscode.window.showInformationMessage('Nothing to redo.');
      return;
    }

    const next = state.future.pop()!;
    state.history.push({ program: state.program, cursorPath: state.cursorPath });

    state.program = next.program;
    state.cursorPath = next.cursorPath;

    updateProjectionDocument(state, provider);

    setTimeout(() => {
      const activeEditor = vscode.window.visibleTextEditors.find(
        e => e.document.uri.toString() === state.projectionUri.toString()
      );
      if (activeEditor) {
        updateEditorDecorationsAndSelection(activeEditor, state);
      }
    }, 50);
  });

  // Navigation helpers
  const navigate = (direction: 'left' | 'right') => {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.uri.scheme !== 'vcse-projection') {return;}

    const state = extensionStates.get(editor.document.uri.toString());
    if (!state) {return;}

    const allPaths = getLinearPaths(state.program);
    const currentIndex = allPaths.findIndex(p => pathsEqual(p, state.cursorPath));

    if (currentIndex === -1) {
      state.cursorPath = [];
    } else {
      let nextIndex = currentIndex;
      if (direction === 'left') {
        nextIndex = currentIndex > 0 ? currentIndex - 1 : currentIndex;
      } else {
        nextIndex = currentIndex < allPaths.length - 1 ? currentIndex + 1 : currentIndex;
      }
      state.cursorPath = allPaths[nextIndex];
    }

    updateEditorDecorationsAndSelection(editor, state);
  };

  const navigateLeftDisposable = vscode.commands.registerCommand('vcse-mode.navigateLeft', () => {
    navigate('left');
  });

  const navigateRightDisposable = vscode.commands.registerCommand('vcse-mode.navigateRight', () => {
    navigate('right');
  });

  // Command: Open Picker
  const openPickerDisposable = vscode.commands.registerCommand('vcse-mode.openPicker', () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.uri.scheme !== 'vcse-projection') {return;}

    const state = extensionStates.get(editor.document.uri.toString());
    if (!state) {return;}

    const span = state.spans.find(s => pathsEqual(s.path, state.cursorPath));
    const isTerm = span ? span.isTerm : true;

    const quickPick = vscode.window.createQuickPick<(vscode.QuickPickItem & { action?: EditAction })>();
    quickPick.placeholder = isTerm
      ? 'Select or type term edit action (e.g. var x, fun f, app, let y, delete)'
      : 'Type name to rename (e.g. x)';

    const getItemsForQuery = (query: string): (vscode.QuickPickItem & { action?: EditAction })[] => {
      const qClean = query.trim();
      const items: (vscode.QuickPickItem & { action?: EditAction })[] = [];

      if (isTerm) {
        // 1. var <name>
        if (qClean.length > 0) {
          items.push({
            label: `var ${qClean}`,
            description: `Replace focused term with 'var ${qClean}'`,
            action: { type: 'var', name: qClean }
          });
        } else {
          items.push({
            label: 'var <name>',
            description: 'Type a name to create var',
          });
        }

        // 2. fun <name>
        if (qClean.length > 0) {
          items.push({
            label: `fun ${qClean}`,
            description: `Wrap focused term in a function 'fun ${qClean} => ...'`,
            action: { type: 'fun', name: qClean }
          });
        } else {
          items.push({
            label: 'fun <name>',
            description: 'Type a name to create function abstraction',
          });
        }

        // 3. app
        if (qClean.length === 0 || 'app'.includes(qClean.toLowerCase())) {
          items.push({
            label: 'app',
            description: 'Apply focused term to a hole: app <focused> ?',
            action: { type: 'app' }
          });
        }

        // 4. let <name>
        if (qClean.length > 0) {
          items.push({
            label: `let ${qClean}`,
            description: `Let-bind focused term: let ${qClean} = ? in <focused>`,
            action: { type: 'let', name: qClean }
          });
        } else {
          items.push({
            label: 'let <name>',
            description: 'Type a name to create let-binding',
          });
        }

        // 5. delete
        if (qClean.length === 0 || 'delete'.includes(qClean.toLowerCase())) {
          items.push({
            label: 'delete',
            description: 'Replace focused term with a hole ?',
            action: { type: 'delete' }
          });
        }

        // 6. cut
        if (qClean.length === 0 || 'cut'.includes(qClean.toLowerCase())) {
          items.push({
            label: 'cut',
            description: 'Cut focused term to clipboard and replace with ?',
            action: { type: 'cut' }
          });
        }

        // 7. copy
        if (qClean.length === 0 || 'copy'.includes(qClean.toLowerCase())) {
          items.push({
            label: 'copy',
            description: 'Copy focused term to clipboard',
            action: { type: 'copy' }
          });
        }

        // 8. paste
        if (state.clipboard !== undefined && typeof state.clipboard !== 'string') {
          if (qClean.length === 0 || 'paste'.includes(qClean.toLowerCase())) {
            items.push({
              label: 'paste',
              description: 'Paste term from clipboard',
              action: { type: 'paste', clipboardNode: state.clipboard }
            });
          }
        }
      } else {
        // Name node
        if (qClean.length > 0) {
          items.push({
            label: `rename ${qClean}`,
            description: `Replace focused name with '${qClean}'`,
            action: { type: 'rename', name: qClean }
          });
        } else {
          items.push({
            label: 'rename <name>',
            description: 'Type a name to rename',
          });
        }

        // cut
        if (qClean.length === 0 || 'cut'.includes(qClean.toLowerCase())) {
          items.push({
            label: 'cut',
            description: 'Cut focused name to clipboard and replace with ?',
            action: { type: 'cut' }
          });
        }

        // copy
        if (qClean.length === 0 || 'copy'.includes(qClean.toLowerCase())) {
          items.push({
            label: 'copy',
            description: 'Copy focused name to clipboard',
            action: { type: 'copy' }
          });
        }

        // paste
        if (state.clipboard !== undefined && typeof state.clipboard === 'string') {
          if (qClean.length === 0 || 'paste'.includes(qClean.toLowerCase())) {
            items.push({
              label: 'paste',
              description: 'Paste name from clipboard',
              action: { type: 'paste', clipboardNode: state.clipboard }
            });
          }
        }
      }

      return items;
    };

    quickPick.items = getItemsForQuery('');

    quickPick.onDidChangeValue(query => {
      quickPick.items = getItemsForQuery(query);
    });

    quickPick.onDidAccept(() => {
      const selected = quickPick.selectedItems[0];
      if (selected && selected.action) {
        try {
          if (selected.action.type === 'cut' || selected.action.type === 'copy') {
            const focusedNode = getNodeAtPath(state.program, state.cursorPath);
            state.clipboard = typeof focusedNode === 'string' ? focusedNode : JSON.parse(JSON.stringify(focusedNode));
          }

          const newProgram = applyEdit(state.program, state.cursorPath, selected.action);
          
          if (selected.action.type !== 'copy') {
            state.history.push({ program: state.program, cursorPath: state.cursorPath });
            state.future = [];
          }

          state.program = newProgram;

          if (!isValidPath(newProgram, state.cursorPath)) {
            state.cursorPath = [];
          }

          updateProjectionDocument(state, provider);

          setTimeout(() => {
            const activeEditor = vscode.window.visibleTextEditors.find(
              e => e.document.uri.toString() === state.projectionUri.toString()
            );
            if (activeEditor) {
              updateEditorDecorationsAndSelection(activeEditor, state);
            }
          }, 50);

        } catch (err: any) {
          vscode.window.showErrorMessage(`Failed to apply edit: ${err.message}`);
        }
      }
      quickPick.dispose();
    });

    quickPick.onDidHide(() => {
      quickPick.dispose();
    });
    quickPick.show();
  });

  // Track active editor selection for click-snapping
  const selectionDisposable = vscode.window.onDidChangeTextEditorSelection(event => {
    if (isUpdatingSelection) {return;}
    const editor = event.textEditor;
    if (editor.document.uri.scheme !== 'vcse-projection') {return;}

    const state = extensionStates.get(editor.document.uri.toString());
    if (!state) {return;}

    const cursorOffset = editor.document.offsetAt(editor.selection.active);
    const containingSpans = state.spans.filter(
      s => cursorOffset >= s.start && cursorOffset <= s.end
    );
    if (containingSpans.length === 0) {return;}

    let bestSpan = containingSpans[0];
    for (const span of containingSpans) {
      const bestLen = bestSpan.end - bestSpan.start;
      const curLen = span.end - span.start;
      if (curLen < bestLen) {
        bestSpan = span;
      } else if (curLen === bestLen) {
        if (span.path.length > bestSpan.path.length) {
          bestSpan = span;
        }
      }
    }

    if (!pathsEqual(state.cursorPath, bestSpan.path)) {
      state.cursorPath = bestSpan.path;
      const startPos = editor.document.positionAt(bestSpan.start);
      const endPos = editor.document.positionAt(bestSpan.end);
      const range = new vscode.Range(startPos, endPos);
      editor.setDecorations(focusDecorationType, [range]);
    }
  });

  // Track active editor change
  const activeEditorDisposable = vscode.window.onDidChangeActiveTextEditor(editor => {
    updateActiveContext(editor);
    if (editor && editor.document.uri.scheme === 'vcse-projection') {
      const state = extensionStates.get(editor.document.uri.toString());
      if (state) {
        updateEditorDecorationsAndSelection(editor, state);
      }
    }
  });

  // Initial update
  updateActiveContext(vscode.window.activeTextEditor);

  context.subscriptions.push(
    enterDisposable,
    leaveDisposable,
    saveDisposable,
    undoDisposable,
    redoDisposable,
    navigateLeftDisposable,
    navigateRightDisposable,
    openPickerDisposable,
    selectionDisposable,
    activeEditorDisposable
  );
}

export function deactivate() {
  extensionStates.clear();
}
