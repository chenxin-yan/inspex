// A made-up consumer package: it knows nothing about inspex, only its own `Specs` interface.
export interface Specs {}

type Operations<Name extends keyof Specs> = Specs[Name] extends { operations: infer O } ? O : never;

export declare function operationId<Name extends keyof Specs>(spec: Name, id: keyof Operations<Name>): void;

// Names the specs' own exports could be mistaken for: a registration must not resolve to these.
export type operations = { otherOperation: {} };
export type $operations = { otherOperation: {} };
