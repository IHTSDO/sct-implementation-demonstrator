/**
 * Minimal evaluator for SDC calculated expressions.
 *
 * Specs write calculated fields the way the HL7 SDC implementation guide does: a FHIRPath
 * `calculatedExpression` whose inputs are `%variables`. The viewer supports the arithmetic
 * subset of FHIRPath needed for clinical scores and derived measurements:
 *
 *   numbers, %variables, + - * /, unary minus, parentheses,
 *   and the functions .power(n), .round(precision?), .sqrt(), .abs()
 *
 * As in FHIRPath, an empty input (or a division by zero) makes the result empty (null).
 * The same expression is exported unchanged as an SDC calculatedExpression.
 */

type Node =
  | { kind: 'number'; value: number }
  | { kind: 'variable'; name: string }
  | { kind: 'negate'; operand: Node }
  | { kind: 'binary'; operator: '+' | '-' | '*' | '/'; left: Node; right: Node }
  | { kind: 'call'; target: Node; name: string; args: Node[] };

type Token =
  | { type: 'number'; value: number }
  | { type: 'variable'; name: string }
  | { type: 'identifier'; name: string }
  | { type: 'symbol'; value: string };

const FUNCTIONS: Record<string, { minArgs: number; maxArgs: number }> = Object.assign(Object.create(null), {
  power: { minArgs: 1, maxArgs: 1 },
  round: { minArgs: 0, maxArgs: 1 },
  sqrt: { minArgs: 0, maxArgs: 0 },
  abs: { minArgs: 0, maxArgs: 0 },
});

export class CalculatedExpressionError extends Error {}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const char = source[i];
    if (/\s/.test(char)) {
      i++;
    } else if (/[0-9]/.test(char)) {
      const match = /^[0-9]+(\.[0-9]+)?/.exec(source.slice(i))!;
      tokens.push({ type: 'number', value: Number(match[0]) });
      i += match[0].length;
    } else if (char === '%') {
      const match = /^%([A-Za-z_][A-Za-z0-9_]*)/.exec(source.slice(i));
      if (!match) {
        throw new CalculatedExpressionError(`Invalid variable at position ${i}`);
      }
      tokens.push({ type: 'variable', name: match[1] });
      i += match[0].length;
    } else if (/[A-Za-z_]/.test(char)) {
      const match = /^[A-Za-z_][A-Za-z0-9_]*/.exec(source.slice(i))!;
      tokens.push({ type: 'identifier', name: match[0] });
      i += match[0].length;
    } else if ('+-*/().,'.includes(char)) {
      tokens.push({ type: 'symbol', value: char });
      i++;
    } else {
      throw new CalculatedExpressionError(`Unexpected character "${char}" at position ${i}`);
    }
  }
  return tokens;
}

class Parser {
  private position = 0;

  constructor(private tokens: Token[]) {}

  parse(): Node {
    const node = this.additive();
    if (this.position < this.tokens.length) {
      throw new CalculatedExpressionError('Unexpected input after the end of the expression');
    }
    return node;
  }

  private peekSymbol(value: string): boolean {
    const token = this.tokens[this.position];
    return token?.type === 'symbol' && token.value === value;
  }

  private expectSymbol(value: string): void {
    if (!this.peekSymbol(value)) {
      throw new CalculatedExpressionError(`Expected "${value}"`);
    }
    this.position++;
  }

  private additive(): Node {
    let node = this.multiplicative();
    while (this.peekSymbol('+') || this.peekSymbol('-')) {
      const operator = (this.tokens[this.position++] as { value: string }).value as '+' | '-';
      node = { kind: 'binary', operator, left: node, right: this.multiplicative() };
    }
    return node;
  }

  private multiplicative(): Node {
    let node = this.unary();
    while (this.peekSymbol('*') || this.peekSymbol('/')) {
      const operator = (this.tokens[this.position++] as { value: string }).value as '*' | '/';
      node = { kind: 'binary', operator, left: node, right: this.unary() };
    }
    return node;
  }

  private unary(): Node {
    if (this.peekSymbol('-')) {
      this.position++;
      return { kind: 'negate', operand: this.unary() };
    }
    return this.postfix();
  }

  private postfix(): Node {
    let node = this.primary();
    while (this.peekSymbol('.')) {
      this.position++;
      const token = this.tokens[this.position++];
      if (token?.type !== 'identifier' || !FUNCTIONS[token.name]) {
        throw new CalculatedExpressionError(
          `Unsupported function; use one of: ${Object.keys(FUNCTIONS).join(', ')}`
        );
      }
      this.expectSymbol('(');
      const args: Node[] = [];
      if (!this.peekSymbol(')')) {
        args.push(this.additive());
        while (this.peekSymbol(',')) {
          this.position++;
          args.push(this.additive());
        }
      }
      this.expectSymbol(')');
      const { minArgs, maxArgs } = FUNCTIONS[token.name];
      if (args.length < minArgs || args.length > maxArgs) {
        throw new CalculatedExpressionError(`Wrong number of arguments for ${token.name}()`);
      }
      node = { kind: 'call', target: node, name: token.name, args };
    }
    return node;
  }

  private primary(): Node {
    const token = this.tokens[this.position++];
    if (!token) {
      throw new CalculatedExpressionError('Unexpected end of expression');
    }
    if (token.type === 'number') {
      return { kind: 'number', value: token.value };
    }
    if (token.type === 'variable') {
      return { kind: 'variable', name: token.name };
    }
    if (token.type === 'symbol' && token.value === '(') {
      const node = this.additive();
      this.expectSymbol(')');
      return node;
    }
    throw new CalculatedExpressionError('Expected a number, a %variable or "("');
  }
}

function evaluateNode(node: Node, variables: Record<string, number | null | undefined>): number | null {
  switch (node.kind) {
    case 'number':
      return node.value;
    case 'variable': {
      const value = variables[node.name];
      return typeof value === 'number' && Number.isFinite(value) ? value : null;
    }
    case 'negate': {
      const value = evaluateNode(node.operand, variables);
      return value === null ? null : -value;
    }
    case 'binary': {
      const left = evaluateNode(node.left, variables);
      const right = evaluateNode(node.right, variables);
      if (left === null || right === null) {
        return null;
      }
      switch (node.operator) {
        case '+': return left + right;
        case '-': return left - right;
        case '*': return left * right;
        case '/': return right === 0 ? null : left / right;
      }
      return null;
    }
    case 'call': {
      const target = evaluateNode(node.target, variables);
      const args = node.args.map(arg => evaluateNode(arg, variables));
      if (target === null || args.some(arg => arg === null)) {
        return null;
      }
      switch (node.name) {
        case 'power': return Math.pow(target, args[0]!);
        case 'sqrt': return target < 0 ? null : Math.sqrt(target);
        case 'abs': return Math.abs(target);
        case 'round': {
          const factor = Math.pow(10, args[0] ?? 0);
          return Math.round(target * factor) / factor;
        }
      }
      return null;
    }
  }
}

function collectVariables(node: Node, names: Set<string>): void {
  switch (node.kind) {
    case 'variable':
      names.add(node.name);
      break;
    case 'negate':
      collectVariables(node.operand, names);
      break;
    case 'binary':
      collectVariables(node.left, names);
      collectVariables(node.right, names);
      break;
    case 'call':
      collectVariables(node.target, names);
      node.args.forEach(arg => collectVariables(arg, names));
      break;
  }
}

/** A parsed calculated expression, ready to evaluate many times. */
export class CalculatedExpression {
  private readonly root: Node;
  /** Names of the %variables the expression uses (binding ids). */
  readonly variables: string[];

  constructor(readonly source: string) {
    this.root = new Parser(tokenize(source)).parse();
    const names = new Set<string>();
    collectVariables(this.root, names);
    this.variables = [...names];
  }

  /** Result of the expression, or null when an input is empty or the result is not a finite number. */
  evaluate(variables: Record<string, number | null | undefined>): number | null {
    const value = evaluateNode(this.root, variables);
    return value !== null && Number.isFinite(value) ? value : null;
  }
}
