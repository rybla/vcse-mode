export type Term =
  | { type: 'var'; name: string }
  | { type: 'fun'; name: string; body: Term }
  | { type: 'app'; func: Term; arg: Term }
  | { type: 'let'; name: string; value: Term; body: Term }
  | { type: 'hole' };

export type PathStep =
  | 'fun-name'
  | 'fun-body'
  | 'let-name'
  | 'let-value'
  | 'let-body'
  | 'var-name'
  | 'app-func'
  | 'app-arg';

export type Path = PathStep[];

export interface NodeSpan {
  path: Path;
  start: number;
  end: number;
  isTerm: boolean;
}

export type EditAction =
  | { type: 'rename'; name: string }
  | { type: 'var'; name: string }
  | { type: 'fun'; name: string }
  | { type: 'app' }
  | { type: 'let'; name: string }
  | { type: 'delete' }
  | { type: 'cut' }
  | { type: 'copy' }
  | { type: 'paste'; clipboardNode: Term | string };

/**
 * Retrieves the Term or string Name node at the specified Path.
 */
export function getNodeAtPath(term: Term, path: Path): Term | string {
  if (path.length === 0) {
    return term;
  }
  const [first, ...rest] = path;
  switch (term.type) {
    case 'var':
      if (first === 'var-name' && rest.length === 0) {
        return term.name;
      }
      break;
    case 'fun':
      if (first === 'fun-name' && rest.length === 0) {
        return term.name;
      }
      if (first === 'fun-body') {
        return getNodeAtPath(term.body, rest);
      }
      break;
    case 'app':
      if (first === 'app-func') {
        return getNodeAtPath(term.func, rest);
      }
      if (first === 'app-arg') {
        return getNodeAtPath(term.arg, rest);
      }
      break;
    case 'let':
      if (first === 'let-name' && rest.length === 0) {
        return term.name;
      }
      if (first === 'let-value') {
        return getNodeAtPath(term.value, rest);
      }
      if (first === 'let-body') {
        return getNodeAtPath(term.body, rest);
      }
      break;
  }
  throw new Error(`Invalid path step ${first} on term type ${term.type}`);
}

/**
 * Validates that an arbitrary object matches the Term type structure.
 */
export function isValidTerm(obj: any): obj is Term {
  if (!obj || typeof obj !== 'object') {return false;}
  switch (obj.type) {
    case 'hole':
      return true;
    case 'var':
      return typeof obj.name === 'string';
    case 'fun':
      return typeof obj.name === 'string' && isValidTerm(obj.body);
    case 'app':
      return isValidTerm(obj.func) && isValidTerm(obj.arg);
    case 'let':
      return typeof obj.name === 'string' && isValidTerm(obj.value) && isValidTerm(obj.body);
    default:
      return false;
  }
}

/**
 * Linear pre-order traversal paths generator.
 * Traverses all selectable term and name nodes in the AST in a deterministic pre-order.
 */
export function getLinearPaths(term: Term, currentPath: Path = []): Path[] {
  const paths: Path[] = [currentPath];
  switch (term.type) {
    case 'hole':
      break;
    case 'var':
      paths.push([...currentPath, 'var-name']);
      break;
    case 'fun':
      paths.push([...currentPath, 'fun-name']);
      paths.push(...getLinearPaths(term.body, [...currentPath, 'fun-body']));
      break;
    case 'app':
      paths.push(...getLinearPaths(term.func, [...currentPath, 'app-func']));
      paths.push(...getLinearPaths(term.arg, [...currentPath, 'app-arg']));
      break;
    case 'let':
      paths.push([...currentPath, 'let-name']);
      paths.push(...getLinearPaths(term.value, [...currentPath, 'let-value']));
      paths.push(...getLinearPaths(term.body, [...currentPath, 'let-body']));
      break;
  }
  return paths;
}

/**
 * Pretty-prints a term while recording the exact start/end character offsets (spans) for all subnodes.
 * Child terms are always wrapped in parentheses.
 */
export function prettyPrint(term: Term): { text: string; spans: NodeSpan[] } {
  const spans: NodeSpan[] = [];
  let buffer = '';

  function append(str: string): number {
    const start = buffer.length;
    buffer += str;
    return start;
  }

  function printNode(t: Term, path: Path) {
    const termContentStart = buffer.length;

    switch (t.type) {
      case 'hole': {
        append('?');
        break;
      }
      case 'var': {
        append('var ');
        const nameStart = append(t.name);
        const nameEnd = buffer.length;
        spans.push({
          path: [...path, 'var-name'],
          start: nameStart,
          end: nameEnd,
          isTerm: false,
        });
        break;
      }
      case 'fun': {
        append('fun ');
        const nameStart = append(t.name);
        const nameEnd = buffer.length;
        spans.push({
          path: [...path, 'fun-name'],
          start: nameStart,
          end: nameEnd,
          isTerm: false,
        });
        append(' => (');
        printNode(t.body, [...path, 'fun-body']);
        append(')');
        break;
      }
      case 'app': {
        append('app (');
        printNode(t.func, [...path, 'app-func']);
        append(') (');
        printNode(t.arg, [...path, 'app-arg']);
        append(')');
        break;
      }
      case 'let': {
        append('let ');
        const nameStart = append(t.name);
        const nameEnd = buffer.length;
        spans.push({
          path: [...path, 'let-name'],
          start: nameStart,
          end: nameEnd,
          isTerm: false,
        });
        append(' = (');
        printNode(t.value, [...path, 'let-value']);
        append(') in (');
        printNode(t.body, [...path, 'let-body']);
        append(')');
        break;
      }
    }

    const termContentEnd = buffer.length;

    spans.push({
      path,
      start: termContentStart,
      end: termContentEnd,
      isTerm: true,
    });
  }

  printNode(term, []);

  // Sort spans primarily by path length (deepest/innermost first) or start/end positions.
  return { text: buffer, spans };
}

/**
 * Checks if a path is valid on a given term.
 */
export function isValidPath(term: Term, path: Path): boolean {
  if (path.length === 0) {return true;}
  const [first, ...rest] = path;
  switch (term.type) {
    case 'var':
      return first === 'var-name' && rest.length === 0;
    case 'fun':
      if (first === 'fun-name') {return rest.length === 0;}
      if (first === 'fun-body') {return isValidPath(term.body, rest);}
      break;
    case 'app':
      if (first === 'app-func') {return isValidPath(term.func, rest);}
      if (first === 'app-arg') {return isValidPath(term.arg, rest);}
      break;
    case 'let':
      if (first === 'let-name') {return rest.length === 0;}
      if (first === 'let-value') {return isValidPath(term.value, rest);}
      if (first === 'let-body') {return isValidPath(term.body, rest);}
      break;
  }
  return false;
}

/**
 * Applies a structural edit action immutably.
 */
export function applyEdit(term: Term, path: Path, action: EditAction): Term {
  if (path.length === 0) {
    // We are at the targeted term node
    if (action.type === 'var') {
      return { type: 'var', name: action.name };
    }
    if (action.type === 'fun') {
      return { type: 'fun', name: action.name, body: term };
    }
    if (action.type === 'app') {
      return { type: 'app', func: term, arg: { type: 'hole' } };
    }
    if (action.type === 'let') {
      return { type: 'let', name: action.name, value: { type: 'hole' }, body: term };
    }
    if (action.type === 'delete' || action.type === 'cut') {
      return { type: 'hole' };
    }
    if (action.type === 'copy') {
      return term;
    }
    if (action.type === 'paste') {
      if (typeof action.clipboardNode === 'string') {
        throw new Error('Cannot paste a name onto a term node');
      }
      return JSON.parse(JSON.stringify(action.clipboardNode));
    }
    throw new Error(`Invalid action ${action.type} at term node`);
  }

  const [first, ...rest] = path;
  switch (term.type) {
    case 'var':
      if (first === 'var-name' && rest.length === 0) {
        if (action.type === 'rename') {
          return { type: 'var', name: action.name };
        }
        if (action.type === 'cut') {
          return { type: 'var', name: '?' };
        }
        if (action.type === 'copy') {
          return term;
        }
        if (action.type === 'paste') {
          if (typeof action.clipboardNode !== 'string') {
            throw new Error('Cannot paste a term onto a name node');
          }
          return { type: 'var', name: action.clipboardNode };
        }
      }
      break;

    case 'fun':
      if (first === 'fun-name' && rest.length === 0) {
        if (action.type === 'rename') {
          return { type: 'fun', name: action.name, body: term.body };
        }
        if (action.type === 'cut') {
          return { type: 'fun', name: '?', body: term.body };
        }
        if (action.type === 'copy') {
          return term;
        }
        if (action.type === 'paste') {
          if (typeof action.clipboardNode !== 'string') {
            throw new Error('Cannot paste a term onto a name node');
          }
          return { type: 'fun', name: action.clipboardNode, body: term.body };
        }
      }
      if (first === 'fun-body') {
        return { type: 'fun', name: term.name, body: applyEdit(term.body, rest, action) };
      }
      break;

    case 'app':
      if (first === 'app-func') {
        return { type: 'app', func: applyEdit(term.func, rest, action), arg: term.arg };
      }
      if (first === 'app-arg') {
        return { type: 'app', func: term.func, arg: applyEdit(term.arg, rest, action) };
      }
      break;

    case 'let':
      if (first === 'let-name' && rest.length === 0) {
        if (action.type === 'rename') {
          return { type: 'let', name: action.name, value: term.value, body: term.body };
        }
        if (action.type === 'cut') {
          return { type: 'let', name: '?', value: term.value, body: term.body };
        }
        if (action.type === 'copy') {
          return term;
        }
        if (action.type === 'paste') {
          if (typeof action.clipboardNode !== 'string') {
            throw new Error('Cannot paste a term onto a name node');
          }
          return { type: 'let', name: action.clipboardNode, value: term.value, body: term.body };
        }
      }
      if (first === 'let-value') {
        return { type: 'let', name: term.name, value: applyEdit(term.value, rest, action), body: term.body };
      }
      if (first === 'let-body') {
        return { type: 'let', name: term.name, value: term.value, body: applyEdit(term.body, rest, action) };
      }
      break;
  }

  throw new Error(`Invalid path step ${first} for term type ${term.type}`);
}
