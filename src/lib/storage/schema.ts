/**
 * 轻量字段校验 DSL：共通化各持久化模块手写的 schema 解析与归一化。
 * 每个字段都是 { parse(raw) } 形状，可自由组合；object 提供 strict（抛错）
 * 与 looseObject（宽容回退，适合运行时可变集合文档）两种模式。
 */

export class SchemaError extends Error {
  constructor(message: string) {
    super(`schema: ${message}`);
    this.name = "SchemaError";
  }
}

export type Field<T> = {
  parse: (raw: unknown) => T;
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function fString(opts?: {
  nonEmpty?: boolean;
  trim?: boolean;
  pattern?: RegExp;
  maxLength?: number;
}): Field<string> {
  return {
    parse: (raw) => {
      if (typeof raw !== "string") throw new SchemaError("expected string");
      let value = opts?.trim ? raw.trim() : raw;
      if (opts?.nonEmpty && value.length === 0) throw new SchemaError("expected non-empty string");
      if (opts?.pattern && !opts.pattern.test(value)) throw new SchemaError("pattern mismatch");
      if (opts?.maxLength !== undefined && value.length > opts.maxLength) {
        throw new SchemaError(`string too long (max ${opts.maxLength})`);
      }
      return value;
    },
  };
}

export function fBoolean(): Field<boolean> {
  return {
    parse: (raw) => {
      if (typeof raw !== "boolean") throw new SchemaError("expected boolean");
      return raw;
    },
  };
}

export function fNumber(opts?: { int?: boolean; min?: number; max?: number }): Field<number> {
  return {
    parse: (raw) => {
      if (typeof raw !== "number" || !Number.isFinite(raw))
        throw new SchemaError("expected number");
      if (opts?.int && !Number.isInteger(raw)) throw new SchemaError("expected integer");
      if (opts?.min !== undefined && raw < opts.min)
        throw new SchemaError(`expected >= ${opts.min}`);
      if (opts?.max !== undefined && raw > opts.max)
        throw new SchemaError(`expected <= ${opts.max}`);
      return raw;
    },
  };
}

export function fEnum<T extends string>(values: readonly T[]): Field<T> {
  return {
    parse: (raw) => {
      if (typeof raw !== "string" || !(values as readonly string[]).includes(raw)) {
        throw new SchemaError(`expected one of [${values.join(", ")}]`);
      }
      return raw as T;
    },
  };
}

export function fIsoDate(): Field<string> {
  return fString({ pattern: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/ });
}

export function fLiteral<const T extends string | number | boolean>(value: T): Field<T> {
  return {
    parse: (raw) => {
      if (raw !== value) throw new SchemaError(`expected literal ${String(value)}`);
      return value;
    },
  };
}

export function fOptional<T>(inner: Field<T>): Field<T | undefined> {
  return {
    parse: (raw) => (raw === undefined || raw === null ? undefined : inner.parse(raw)),
  };
}

/** 非法值不抛错，回退 undefined（用于宽松场景下的单字段） */
export function fSane<T>(inner: Field<T>): Field<T | undefined> {
  return {
    parse: (raw) => {
      try {
        return raw === undefined || raw === null ? undefined : inner.parse(raw);
      } catch {
        return undefined;
      }
    },
  };
}

export function fArray<T>(item: Field<T>, opts?: { maxItems?: number }): Field<T[]> {
  return {
    parse: (raw) => {
      if (!Array.isArray(raw)) throw new SchemaError("expected array");
      if (opts?.maxItems !== undefined && raw.length > opts.maxItems) {
        throw new SchemaError(`array too long (max ${opts.maxItems})`);
      }
      return raw.map((entry) => item.parse(entry));
    },
  };
}

/** 宽容数组：非法输入回退 []，逐项解析失败仅丢弃该项 */
export function fSaneArray<T>(item: Field<T>, opts?: { maxItems?: number }): Field<T[]> {
  return {
    parse: (raw) => {
      if (!Array.isArray(raw)) return [];
      const out: T[] = [];
      for (const entry of raw) {
        try {
          out.push(item.parse(entry));
        } catch {
          /* 跳过非法项 */
        }
        if (opts?.maxItems !== undefined && out.length >= opts.maxItems) break;
      }
      return out;
    },
  };
}

export function fRecord<V>(value: Field<V>): Field<Record<string, V>> {
  return {
    parse: (raw) => {
      if (!isPlainObject(raw)) throw new SchemaError("expected record object");
      const out: Record<string, V> = {};
      for (const [key, entry] of Object.entries(raw)) {
        out[key] = value.parse(entry);
      }
      return out;
    },
  };
}

/** 宽容 record：非法输入回退 {}，非法值项丢弃 */
export function fSaneRecord<V>(value: Field<V>): Field<Record<string, V>> {
  return {
    parse: (raw) => {
      if (!isPlainObject(raw)) return {};
      const out: Record<string, V> = {};
      for (const [key, entry] of Object.entries(raw)) {
        try {
          out[key] = value.parse(entry);
        } catch {
          /* 跳过非法项 */
        }
      }
      return out;
    },
  };
}

type FieldsShape = Record<string, Field<unknown>>;

type InferField<F> = F extends Field<infer T> ? T : never;
type OptionalKeys<S extends FieldsShape> = {
  [K in keyof S]: undefined extends InferField<S[K]> ? K : never;
}[keyof S];
type RequiredKeys<S extends FieldsShape> = Exclude<keyof S, OptionalKeys<S>>;

export type InferFields<S extends FieldsShape> = {
  [K in RequiredKeys<S>]: InferField<S[K]>;
} & {
  [K in OptionalKeys<S>]?: InferField<S[K]>;
};

export function object<S extends FieldsShape>(fields: S): Field<InferFields<S>> {
  return {
    parse: (raw) => {
      if (!isPlainObject(raw)) throw new SchemaError("expected object");
      const out = {} as InferFields<S>;
      for (const key of Object.keys(fields) as Array<keyof S>) {
        (out as Record<string, unknown>)[key as string] = fields[key].parse(raw[key as string]);
      }
      return out;
    },
  };
}

/** 在 strict object 基础上保留未知字段（透传），适合允许字段演进的文档 */
export function looseObject<S extends FieldsShape>(fields: S): Field<InferFields<S>> {
  const strict = object(fields);
  return {
    parse: (raw) => {
      if (!isPlainObject(raw)) throw new SchemaError("expected object");
      const parsed = strict.parse(raw);
      return { ...raw, ...parsed };
    },
  };
}

export function withDefault<T>(inner: Field<T | undefined>, fallback: T): Field<T> {
  return {
    parse: (raw) => {
      const value = inner.parse(raw);
      return value === undefined ? fallback : value;
    },
  };
}

/**
 * 宽容回退：字段缺失或值非法（SchemaError）时求值 fallback。
 * 非 SchemaError（程序 bug）照常抛出。
 */
export function withFallback<T>(inner: Field<T | undefined>, makeFallback: () => T): Field<T> {
  return {
    parse: (raw) => {
      try {
        const value = inner.parse(raw);
        return value === undefined ? makeFallback() : value;
      } catch (err) {
        if (err instanceof SchemaError) return makeFallback();
        throw err;
      }
    },
  };
}
