/* SPDX-License-Identifier: BSD-3-Clause */
/**
 * stealify/lib/core/streams.mts — Linear WebStream Tree & AST Base Classes.
 *
 * Every tree structure (AST, module graph, CAS tree) extends WHATWG Web Streams
 * so tree traversal is always a flat, backpressure-aware linear compute stream.
 */

export interface AstNode {
  readonly kind: string;
  readonly depth: number;
  readonly name?: string;
  readonly value?: string;
  readonly span?: readonly [start: number, end: number];
}

export interface TreeNode<T = unknown> {
  readonly key: string;
  readonly value: T;
  readonly children?: readonly TreeNode<T>[];
}

/**
 * Linearizes any hierarchical tree into a flat `ReadableStream` via pre-order DFS.
 */
export class TreeStream<T = unknown> extends ReadableStream<{ readonly depth: number; readonly node: TreeNode<T> }> {
  readonly #root: TreeNode<T>;

  constructor(root: TreeNode<T>) {
    const stack: { depth: number; node: TreeNode<T> }[] = [{ depth: 0, node: root }];
    super({
      pull(controller) {
        const next = stack.pop();
        if (!next) {
          controller.close();
          return;
        }
        controller.enqueue(next);
        const kids = next.node.children;
        if (kids) {
          for (let i = kids.length - 1; i >= 0; i--) {
            stack.push({ depth: next.depth + 1, node: kids[i] });
          }
        }
      },
    });
    this.#root = root;
  }

  get root(): TreeNode<T> {
    return this.#root;
  }

  async toArray(): Promise<{ readonly depth: number; readonly node: TreeNode<T> }[]> {
    const out: { readonly depth: number; readonly node: TreeNode<T> }[] = [];
    const reader = this.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      out.push(value);
    }
    return out;
  }
}

/**
 * Flat linear AST stream extending `ReadableStream<AstNode>`.
 */
export class AstStream extends ReadableStream<AstNode> {
  readonly #origin: string;

  constructor(nodes: Iterable<AstNode>, origin = 'memory://ast') {
    const iter = nodes[Symbol.iterator]();
    super({
      pull(controller) {
        const step = iter.next();
        if (step.done) {
          controller.close();
        } else {
          controller.enqueue(step.value);
        }
      },
    });
    this.#origin = origin;
  }

  get origin(): string {
    return this.#origin;
  }
}

/**
 * Streaming AST-to-text / IR emitter extending `TransformStream`.
 */
export class AstTransform<O = string> extends TransformStream<AstNode, O> {
  constructor(project: (node: AstNode) => O | undefined) {
    super({
      transform(chunk, controller) {
        const out = project(chunk);
        if (out !== undefined) controller.enqueue(out);
      },
    });
  }
}

/**
 * 7-Tuple Execution Model:
 * One producer (`ReadableStream<I>`) that `.tee()`s into N `TransformStream<I, O>`
 * branches, all converging and draining into a single `WritableStream<O>` sink.
 * Every `run()` is simply a drain to a sink.
 */
export class Pipeline7Tuple<I, O = I> {
  readonly #producer: ReadableStream<I>;
  readonly #branches: TransformStream<I, O>[] = [];

  constructor(producer: ReadableStream<I>) {
    this.#producer = producer;
  }

  branch(transform: TransformStream<I, O>): this {
    this.#branches.push(transform);
    return this;
  }

  async drain(sink: WritableStream<O>): Promise<void> {
    if (this.#branches.length === 0) {
      await (this.#producer as unknown as ReadableStream<O>).pipeTo(sink);
      return;
    }
    if (this.#branches.length === 1) {
      await this.#producer.pipeThrough(this.#branches[0]).pipeTo(sink);
      return;
    }

    /* Fan-out single producer via .tee() across all N transform branches */
    const tees: ReadableStream<I>[] = [];
    let current = this.#producer;
    for (let i = 0; i < this.#branches.length - 1; i++) {
      const [left, right] = current.tee();
      tees.push(left);
      current = right;
    }
    tees.push(current);

    /* Converge all transformed branches into the single sink */
    const writer = sink.getWriter();
    try {
      await Promise.all(
        tees.map(async (stream, idx) => {
          const reader = stream.pipeThrough(this.#branches[idx]).getReader();
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            await writer.write(value);
          }
        }),
      );
      await writer.close();
    } catch (err) {
      await writer.abort(err);
      throw err;
    }
  }
}
