// Answers the content mapper protocol's requests; src/server.ts connects it to stdio.

import { formatOf, unsupportedDocumentMessage } from '../formats/index.ts';
import { ProblemCode, type SpecProblem } from '../problems.ts';
import { createProjectCache, type ProjectCache } from './cache.ts';
import { type MapperOptions, parseOptions } from './options.ts';
import {
  type InitializeParams,
  type InitializeResult,
  type OpenProjectParams,
  type OpenProjectResult,
  SpanMapKind,
  type TransformParams,
  type TransformResult,
} from './protocol.ts';

interface Project {
  options: MapperOptions;
  cache: ProjectCache;
}

function unreadable(problems: SpecProblem[]): TransformResult {
  return {
    text: 'export {};\n',
    extension: '.ts',
    diagnostics: problems.map(({ start, length, code, message }) => ({
      start,
      length,
      code,
      messageText: message,
    })),
  };
}

export class Mapper {
  readonly #projects = new Map<string, Project>();
  readonly #codeIdentity: string;

  /** `codeIdentity` changes whenever the generator's code does; it keys the cache. */
  constructor(codeIdentity: string) {
    this.#codeIdentity = codeIdentity;
  }

  initialize({ positionEncodings }: InitializeParams): InitializeResult {
    // UTF-16, so that JavaScript string indices are positions.
    if (!positionEncodings.includes('utf-16')) {
      throw new Error('inspex needs the utf-16 position encoding.');
    }
    return { positionEncoding: 'utf-16', diagnosticSource: 'inspex' };
  }

  openProject({ configFileName, projectHandle, options }: OpenProjectParams): OpenProjectResult {
    const parsed = parseOptions(options);
    this.#projects.set(projectHandle, {
      options: parsed.options,
      cache: createProjectCache({ configFileName, codeIdentity: this.#codeIdentity }),
    });
    return parsed.diagnostics.length ? { optionDiagnostics: parsed.diagnostics } : {};
  }

  closeProject(projectHandle: string): void {
    this.#projects.delete(projectHandle);
  }

  transform({ fileName, content, projectHandle }: TransformParams): TransformResult {
    const project = this.#projects.get(projectHandle) ?? {
      options: parseOptions(undefined).options,
      cache: createProjectCache({ configFileName: '', codeIdentity: this.#codeIdentity }),
    };
    const spec = formatOf(fileName);
    if (!spec) {
      return unreadable([
        {
          start: 0,
          length: 0,
          code: ProblemCode.UnsupportedDocument,
          message: unsupportedDocumentMessage,
        },
      ]);
    }
    const mapped = project.cache.getOrGenerate(
      {
        format: spec.format.suffix,
        settings: JSON.stringify({ markers: project.options.readWriteMarkers }),
        content,
      },
      () => spec.format.map(content, project.options),
    );
    if (mapped.text === undefined) return unreadable(mapped.problems);

    const result: TransformResult = {
      // Checking large generated declarations costs more than using them.
      text: `// @ts-nocheck\n${mapped.text}`,
      extension: '.ts',
    };
    const { register } = project.options;
    if (register) {
      const { text, nameStart, nameLength } = spec.format.registration({
        fileName,
        name: spec.name,
        register,
      });
      result.supplemental = [
        {
          text: `${text}export {};\n`,
          extension: '.ts',
          // The name comes from the filename, so anchor its diagnostics at the start of the spec.
          mappings: [[nameStart, nameLength, 0, 0, SpanMapKind.Atom, 0]],
        },
      ];
    }
    return result;
  }
}
