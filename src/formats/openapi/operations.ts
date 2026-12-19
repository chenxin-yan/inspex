// Path items and operations: parameters, request bodies, responses and headers.

import { ProblemCode } from '../../problems.ts';
import {
  type Context,
  isArray,
  isObject,
  isParameterLocation,
  type Json,
  type Location,
  methods,
  type ParameterLocation,
  parameterLocations,
} from './context.ts';
import { at, escapePointer, formatPointer, resolveRefLoosely, segments } from './refs.ts';
import type { SchemaEmitter } from './schema.ts';
import { atom, jsDoc, NEVER, objectType, propertyKey, STRING, type Type, UNKNOWN } from './type-text.ts';

interface LocatedParameter {
  readonly parameter: unknown;
  readonly location: Location;
}

interface ResolvedParameter {
  readonly raw: Json;
  readonly name: string;
  readonly in: ParameterLocation;
  readonly required: boolean;
  /** The type of a `$ref` entry; an inline one is typed where it is emitted, by its place. */
  readonly type: Type | undefined;
}

interface ResolvedLocatedParameter extends LocatedParameter {
  readonly resolved: ResolvedParameter;
}

export class OperationEmitter {
  readonly #ctx: Context;
  readonly #schema: SchemaEmitter;
  readonly #operations: string[] = [];
  /** operationId -> location of its first use. */
  readonly #operationIds = new Map<string, Location>();

  constructor(ctx: Context, schema: SchemaEmitter) {
    this.#ctx = ctx;
    this.#schema = schema;
  }

  get operations(): readonly string[] {
    return this.#operations;
  }

  pathItem(item: Json, path: string, location: Location): Type {
    const sharedEntries = locatedList(item.parameters, at(location, 'parameters'));
    const sharedByKey = new Map<string, ResolvedLocatedParameter>();
    for (const entry of this.#resolveParameters(sharedEntries)) {
      sharedByKey.set(`${entry.resolved.in}\0${entry.resolved.name}`, entry);
    }
    const members = [this.#parametersMember([...sharedByKey.values()], `${path}/parameters`)];
    for (const method of methods) {
      const operation = item[method];
      const operationLocation = at(location, method);
      if (operation === undefined) {
        members.push(`${method}?: never;`);
        continue;
      }
      if (!isObject(operation)) {
        this.#ctx.report(operationLocation, ProblemCode.InvalidValue, 'Expected an operation object; left out');
        members.push(`${method}?: never;`);
        continue;
      }
      const operationPath = `${path}/${method}`;
      let type: Type;
      if ('$ref' in operation) {
        type = this.#schema.refType(operation.$ref, at(operationLocation, '$ref'), 'operation');
      } else {
        // An operation's parameter replaces the path item's one with the same name and location.
        const merged = new Map(sharedByKey);
        const opEntries = locatedList(operation.parameters, at(operationLocation, 'parameters'));
        for (const entry of this.#resolveParameters(opEntries)) {
          merged.set(`${entry.resolved.in}\0${entry.resolved.name}`, entry);
        }
        const parameters = [...merged.values()];
        const id = operation.operationId;
        const firstUse = typeof id === 'string' && id ? this.#operationIds.get(id) : undefined;
        if (typeof id === 'string' && id && firstUse) {
          this.#ctx.report(
            at(operationLocation, 'operationId'),
            ProblemCode.DuplicateOperationId,
            `Duplicate operationId "${id}", first used at ${formatPointer(segments(firstUse))}; this operation is typed inline in paths and left out of operations`,
          );
        }
        const operationType = objectType(
          this.#operationMembers(operation, parameters, operationPath, operationLocation),
        );
        if (typeof id === 'string' && id && !firstUse) {
          // Upstream replaces "#" with "/" here, so "a#b" and "a/b" collide; inspex keeps the operationId.
          this.#operationIds.set(id, at(operationLocation, 'operationId'));
          this.#operations.push(`${propertyKey(id)}: ${operationType.text};`);
          type = atom(`operations[${JSON.stringify(id)}]`);
        } else {
          type = operationType;
        }
      }
      members.push(`${jsDoc(operation)}${method}: ${type.text};`);
    }
    return objectType(members);
  }

  parameterType(parameter: Json, path: string, location: Location): Type {
    return parameter.schema !== undefined
      ? this.#schema.schemaType(parameter.schema, path, at(location, 'schema'))
      : STRING;
  }

  requestBodyType(body: Json, path: string, location: Location): Type {
    const members = this.#contentMembers({
      content: body.content,
      path,
      location,
      allowRef: true,
    });
    return objectType([`content: ${objectType(members.length ? members : ['"*/*"?: never;']).text};`]);
  }

  responseType(response: Json, path: string, location: Location): Type {
    const headers: string[] = [];
    if (isObject(response.headers)) {
      for (const [name, header] of Object.entries(response.headers)) {
        const headerLocation = at(location, 'headers', name);
        let type: Type;
        let optional = true;
        if (!isObject(header)) {
          this.#ctx.report(headerLocation, ProblemCode.InvalidValue, 'Expected a header object; typed as unknown');
          type = UNKNOWN;
        } else if ('$ref' in header) {
          type = this.#schema.refType(header.$ref, at(headerLocation, '$ref'), 'headers');
          optional = false;
        } else {
          type = this.headerType(header, `${path}/headers/${escapePointer(name)}`, headerLocation);
          optional = !header.required;
        }
        headers.push(`${jsDoc(header)}${propertyKey(name)}${optional ? '?' : ''}: ${type.text};`);
      }
    }
    headers.push('[name: string]: unknown;');
    const content = this.#contentMembers({
      content: response.content,
      path,
      location,
      allowRef: false,
    });
    return objectType([
      `headers: ${objectType(headers).text};`,
      content.length ? `content: ${objectType(content).text};` : 'content?: never;',
    ]);
  }

  headerType(header: Json, path: string, location: Location): Type {
    if (header.schema !== undefined) {
      return this.#schema.schemaType(header.schema, path, at(location, 'schema'));
    }
    if (header.content) {
      const members = this.#contentMembers({
        content: header.content,
        path,
        location,
        allowRef: true,
      });
      return objectType(members);
    }
    return UNKNOWN;
  }

  #operationMembers(
    operation: Json,
    parameters: ResolvedLocatedParameter[],
    path: string,
    location: Location,
  ): string[] {
    const members = [this.#parametersMember(parameters, path)];
    const body = operation.requestBody;
    if (isObject(body)) {
      const bodyLocation = at(location, 'requestBody');
      const type =
        '$ref' in body
          ? this.#schema.refType(body.$ref, at(bodyLocation, '$ref'), 'requestBodies')
          : this.requestBodyType(body, `${path}/requestBody`, bodyLocation);
      const resolved = '$ref' in body ? resolveRefLoosely(this.#ctx.doc, body.$ref) : body;
      const required = isObject(resolved) && !!resolved.required;
      members.push(`${jsDoc(body)}requestBody${required ? '' : '?'}: ${type.text};`);
    } else {
      members.push('requestBody?: never;');
    }
    const responses = isObject(operation.responses) ? operation.responses : {};
    members.push(`responses: ${this.#responsesType(responses, path, at(location, 'responses')).text};`);
    return members;
  }

  #resolveParameters(entries: LocatedParameter[]): ResolvedLocatedParameter[] {
    const out: ResolvedLocatedParameter[] = [];
    for (const entry of entries) {
      const resolved = this.#resolveParameter(entry);
      if (resolved) out.push({ ...entry, resolved });
    }
    return out;
  }

  /**
   * The validated parameter object an entry stands for, or undefined after reporting why it is left out:
   * an unresolved `$ref`, or no string `name` and `in` of query, header, path or cookie.
   */
  #resolveParameter({ parameter, location }: LocatedParameter): ResolvedParameter | undefined {
    let resolved = parameter;
    let type: Type | undefined;
    if (isObject(parameter) && '$ref' in parameter) {
      resolved = resolveRefLoosely(this.#ctx.doc, parameter.$ref);
      // Typed here, not where it is emitted: an entry that a later one replaces is never emitted, and a
      // $ref that cannot be used would go unreported.
      type = this.#schema.refType(
        parameter.$ref,
        at(location, '$ref'),
        'parameters',
        isObject(resolved) ? 'typed as unknown' : 'left out',
      );
      if (!isObject(resolved)) return undefined;
    }
    if (!isObject(resolved)) {
      this.#ctx.report(location, ProblemCode.InvalidValue, 'Expected a parameter object; left out');
      return undefined;
    }
    if (typeof resolved.name !== 'string' || !isParameterLocation(resolved.in)) {
      this.#ctx.report(
        location,
        ProblemCode.InvalidValue,
        'A parameter needs a string "name" and an "in" of query, header, path or cookie; left out',
      );
      return undefined;
    }
    return {
      raw: resolved,
      name: resolved.name,
      in: resolved.in,
      required: !!resolved.required,
      type,
    };
  }

  #parametersMember(parameters: ResolvedLocatedParameter[], path: string): string {
    const groups = parameterLocations.map(where => {
      const members: string[] = [];
      let allOptional = true;
      for (const { location, resolved } of parameters) {
        if (resolved.in !== where) continue;
        const optional = where !== 'path' && !resolved.required;
        allOptional &&= optional;
        const type =
          resolved.type ??
          this.parameterType(resolved.raw, `${path}/parameters/${where}/${escapePointer(resolved.name)}`, location);
        members.push(`${jsDoc(resolved.raw)}${propertyKey(resolved.name)}${optional ? '?' : ''}: ${type.text};`);
      }
      return `${where}${allOptional ? '?' : ''}: ${members.length ? objectType(members).text : 'never'};`;
    });
    return `parameters: ${objectType(groups).text};`;
  }

  #contentMembers(params: { content: unknown; path: string; location: Location; allowRef: boolean }): string[] {
    const { content, path, location, allowRef } = params;
    if (!isObject(content)) return [];
    return Object.entries(content).map(([mediaType, media]) => {
      const mediaPath = `${path}/content/${escapePointer(mediaType)}`;
      const mediaLocation = at(location, 'content', mediaType);
      let type: Type;
      if (!isObject(media)) {
        this.#ctx.report(mediaLocation, ProblemCode.InvalidValue, 'Expected a media type object; typed as unknown');
        type = UNKNOWN;
      } else if (allowRef && '$ref' in media) {
        type = this.#schema.schemaType(media, mediaPath, mediaLocation);
      } else {
        type =
          media.schema !== undefined
            ? this.#schema.schemaType(media.schema, mediaPath, at(mediaLocation, 'schema'))
            : UNKNOWN;
      }
      return `${jsDoc(media)}${propertyKey(mediaType)}: ${type.text};`;
    });
  }

  #responsesType(responses: Json, path: string, location: Location): Type {
    const members = Object.entries(responses).map(([status, response]) => {
      const responseLocation = at(location, status);
      let type: Type;
      if (!isObject(response)) {
        this.#ctx.report(responseLocation, ProblemCode.InvalidValue, 'Expected a response object; typed as unknown');
        type = UNKNOWN;
      } else if ('$ref' in response) {
        type = this.#schema.refType(response.$ref, at(responseLocation, '$ref'), 'responses');
      } else {
        type = this.responseType(response, `${path}/responses/${escapePointer(status)}`, responseLocation);
      }
      return `${jsDoc(response)}${propertyKey(status)}: ${type.text};`;
    });
    return members.length ? objectType(members) : NEVER;
  }
}

function locatedList(value: unknown, location: Location): LocatedParameter[] {
  return isArray(value) ? value.map((parameter, i) => ({ parameter, location: at(location, i) })) : [];
}
