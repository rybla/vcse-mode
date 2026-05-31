import * as assert from 'assert';
import * as vscode from 'vscode';
import {
  Term,
  Path,
  isValidTerm,
  prettyPrint,
  getLinearPaths,
  applyEdit,
  isValidPath
} from '../core';

suite('VCSE Mode Core Logic Test Suite', () => {

  // 1. Validation Tests
  test('isValidTerm - identifies valid terms correctly', () => {
    assert.strictEqual(isValidTerm({ type: 'hole' }), true);
    assert.strictEqual(isValidTerm({ type: 'var', name: 'x' }), true);
    assert.strictEqual(isValidTerm({
      type: 'fun',
      name: 'f',
      body: { type: 'hole' }
    }), true);
    assert.strictEqual(isValidTerm({
      type: 'app',
      func: { type: 'var', name: 'f' },
      arg: { type: 'hole' }
    }), true);
    assert.strictEqual(isValidTerm({
      type: 'let',
      name: 'x',
      value: { type: 'hole' },
      body: { type: 'var', name: 'x' }
    }), true);
  });

  test('isValidTerm - rejects invalid structures', () => {
    assert.strictEqual(isValidTerm(null), false);
    assert.strictEqual(isValidTerm(undefined), false);
    assert.strictEqual(isValidTerm({ type: 'var' }), false); // Missing name
    assert.strictEqual(isValidTerm({ type: 'fun', name: 'f' }), false); // Missing body
    assert.strictEqual(isValidTerm({ type: 'app', func: { type: 'hole' } }), false); // Missing arg
    assert.strictEqual(isValidTerm({ type: 'unknown' }), false);
  });

  // 2. Pretty-Printing Tests
  test('prettyPrint - hole term', () => {
    const term: Term = { type: 'hole' };
    const { text, spans } = prettyPrint(term);
    assert.strictEqual(text, '?');
    assert.strictEqual(spans.length, 1);
    assert.deepStrictEqual(spans[0].path, []);
    assert.strictEqual(spans[0].isTerm, true);
    assert.strictEqual(spans[0].start, 0);
    assert.strictEqual(spans[0].end, 1);
  });

  test('prettyPrint - var term', () => {
    const term: Term = { type: 'var', name: 'foo' };
    const { text, spans } = prettyPrint(term);
    assert.strictEqual(text, 'var foo');
    // We expect two spans: the name span ['var-name'] and the term span []
    assert.strictEqual(spans.length, 2);

    const nameSpan = spans.find(s => !s.isTerm);
    const termSpan = spans.find(s => s.isTerm);

    assert.ok(nameSpan && termSpan);
    assert.deepStrictEqual(nameSpan.path, ['var-name']);
    assert.strictEqual(nameSpan.start, 4);
    assert.strictEqual(nameSpan.end, 7);

    assert.deepStrictEqual(termSpan.path, []);
    assert.strictEqual(termSpan.start, 0);
    assert.strictEqual(termSpan.end, 7);
  });

  test('prettyPrint - fun abstraction (wraps child in parentheses)', () => {
    const term: Term = { type: 'fun', name: 'x', body: { type: 'hole' } };
    const { text, spans } = prettyPrint(term);
    assert.strictEqual(text, 'fun x => (?)');

    const bodySpan = spans.find(s => s.path.length === 1 && s.path[0] === 'fun-body');
    assert.ok(bodySpan);
    assert.strictEqual(text.slice(bodySpan.start, bodySpan.end), '?');
  });

  test('prettyPrint - let-binding and application (wraps children in parentheses)', () => {
    const term: Term = {
      type: 'let',
      name: 'y',
      value: { type: 'var', name: 'x' },
      body: {
        type: 'app',
        func: { type: 'var', name: 'f' },
        arg: { type: 'hole' }
      }
    };
    const { text, spans } = prettyPrint(term);
    assert.strictEqual(text, 'let y = (var x) in (app (var f) (?))');

    const valueSpan = spans.find(s => s.path.length === 1 && s.path[0] === 'let-value');
    assert.ok(valueSpan);
    assert.strictEqual(text.slice(valueSpan.start, valueSpan.end), 'var x');

    const bodySpan = spans.find(s => s.path.length === 1 && s.path[0] === 'let-body');
    assert.ok(bodySpan);
    assert.strictEqual(text.slice(bodySpan.start, bodySpan.end), 'app (var f) (?)');
  });

  // 3. Navigation Path Walking Tests
  test('getLinearPaths - linear pre-order list of selectable nodes', () => {
    const term: Term = { type: 'fun', name: 'f', body: { type: 'var', name: 'x' } };
    const paths = getLinearPaths(term);

    const expectedPaths: Path[] = [
      [],                       // fun term
      ['fun-name'],             // 'f' name node
      ['fun-body'],             // var x term
      ['fun-body', 'var-name']  // 'x' name node
    ];

    assert.deepStrictEqual(paths, expectedPaths);
  });

  // 4. Structural Edits Tests - Term Nodes
  test('applyEdit - var on term node', () => {
    const initial: Term = { type: 'hole' };
    const result = applyEdit(initial, [], { type: 'var', name: 'foo' });
    assert.deepStrictEqual(result, { type: 'var', name: 'foo' });
  });

  test('applyEdit - fun on term node', () => {
    const initial: Term = { type: 'var', name: 'x' };
    const result = applyEdit(initial, [], { type: 'fun', name: 'f' });
    assert.deepStrictEqual(result, {
      type: 'fun',
      name: 'f',
      body: { type: 'var', name: 'x' }
    });
  });

  test('applyEdit - app on term node', () => {
    const initial: Term = { type: 'var', name: 'f' };
    const result = applyEdit(initial, [], { type: 'app' });
    assert.deepStrictEqual(result, {
      type: 'app',
      func: { type: 'var', name: 'f' },
      arg: { type: 'hole' }
    });
  });

  test('applyEdit - let on term node', () => {
    const initial: Term = { type: 'var', name: 'body' };
    const result = applyEdit(initial, [], { type: 'let', name: 'x' });
    assert.deepStrictEqual(result, {
      type: 'let',
      name: 'x',
      value: { type: 'hole' },
      body: { type: 'var', name: 'body' }
    });
  });

  test('applyEdit - delete on term node', () => {
    const initial: Term = { type: 'var', name: 'x' };
    const result = applyEdit(initial, [], { type: 'delete' });
    assert.deepStrictEqual(result, { type: 'hole' });
  });

  // 5. Structural Edits Tests - Name Nodes
  test('applyEdit - rename on var-name', () => {
    const initial: Term = { type: 'var', name: 'x' };
    const result = applyEdit(initial, ['var-name'], { type: 'rename', name: 'y' });
    assert.deepStrictEqual(result, { type: 'var', name: 'y' });
  });

  test('applyEdit - rename on fun-name', () => {
    const initial: Term = { type: 'fun', name: 'f', body: { type: 'hole' } };
    const result = applyEdit(initial, ['fun-name'], { type: 'rename', name: 'g' });
    assert.deepStrictEqual(result, { type: 'fun', name: 'g', body: { type: 'hole' } });
  });

  test('applyEdit - rename on let-name', () => {
    const initial: Term = {
      type: 'let',
      name: 'x',
      value: { type: 'hole' },
      body: { type: 'hole' }
    };
    const result = applyEdit(initial, ['let-name'], { type: 'rename', name: 'y' });
    assert.deepStrictEqual(result, {
      type: 'let',
      name: 'y',
      value: { type: 'hole' },
      body: { type: 'hole' }
    });
  });

  // 6. Path Validation Tests
  test('isValidPath - validates paths correctly', () => {
    const term: Term = { type: 'fun', name: 'f', body: { type: 'var', name: 'x' } };
    assert.strictEqual(isValidPath(term, []), true);
    assert.strictEqual(isValidPath(term, ['fun-name']), true);
    assert.strictEqual(isValidPath(term, ['fun-body']), true);
    assert.strictEqual(isValidPath(term, ['fun-body', 'var-name']), true);

    assert.strictEqual(isValidPath(term, ['fun-body', 'fun-name']), false);
    assert.strictEqual(isValidPath(term, ['app-func']), false);
  });

  // 7. Undo/Redo State Logic Tests
  test('Undo and Redo State Transitions', () => {
    let state = {
      program: { type: 'hole' } as Term,
      cursorPath: [] as Path,
      history: [] as { program: Term; cursorPath: Path }[],
      future: [] as { program: Term; cursorPath: Path }[]
    };

    // Simulate an edit action
    const editState = (newProg: Term, newPath: Path) => {
      state.history.push({ program: state.program, cursorPath: state.cursorPath });
      state.future = [];
      state.program = newProg;
      state.cursorPath = newPath;
    };

    // Apply first edit: var x
    editState({ type: 'var', name: 'x' }, []);
    assert.deepStrictEqual(state.program, { type: 'var', name: 'x' });
    assert.strictEqual(state.history.length, 1);
    assert.strictEqual(state.future.length, 0);

    // Apply second edit: rename y
    editState({ type: 'var', name: 'y' }, ['var-name']);
    assert.deepStrictEqual(state.program, { type: 'var', name: 'y' });
    assert.strictEqual(state.history.length, 2);
    assert.strictEqual(state.future.length, 0);

    // Perform Undo
    const undo = () => {
      if (state.history.length === 0) {return;}
      const prev = state.history.pop()!;
      state.future.push({ program: state.program, cursorPath: state.cursorPath });
      state.program = prev.program;
      state.cursorPath = prev.cursorPath;
    };

    undo();
    assert.deepStrictEqual(state.program, { type: 'var', name: 'x' });
    assert.deepStrictEqual(state.cursorPath, []);
    assert.strictEqual(state.history.length, 1);
    assert.strictEqual(state.future.length, 1);

    undo();
    assert.deepStrictEqual(state.program, { type: 'hole' });
    assert.deepStrictEqual(state.cursorPath, []);
    assert.strictEqual(state.history.length, 0);
    assert.strictEqual(state.future.length, 2);

    // Perform Redo
    const redo = () => {
      if (state.future.length === 0) {return;}
      const next = state.future.pop()!;
      state.history.push({ program: state.program, cursorPath: state.cursorPath });
      state.program = next.program;
      state.cursorPath = next.cursorPath;
    };

    redo();
    assert.deepStrictEqual(state.program, { type: 'var', name: 'x' });
    assert.deepStrictEqual(state.cursorPath, []);
    assert.strictEqual(state.history.length, 1);
    assert.strictEqual(state.future.length, 1);

    // Apply another edit (clears future)
    editState({ type: 'fun', name: 'f', body: state.program }, []);
    assert.strictEqual(state.future.length, 0);
    assert.strictEqual(state.history.length, 2);
  });
});
