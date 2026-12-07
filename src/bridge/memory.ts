import { z } from "zod";
import {
  isMemoryTool,
  type MemoryTool,
  type MemoryToolRead,
  type MemoryToolRecords,
  type MemoryToolStatus,
  type MemoryToolWrite,
  memoryActionSchema,
  memoryBrowseSchema,
  memoryToolRecord,
  parseMemoryToolArgs,
  parseValue,
} from "../contracts/index.js";

export {
  isMemoryTool,
  type MemoryTool,
  type MemoryToolRead,
  type MemoryToolRecords,
  type MemoryToolStatus,
  type MemoryToolWrite,
  memoryToolRecord,
  parseMemoryToolArgs,
};

export const parseMemoryAction = (value: unknown) => parseValue(memoryActionSchema, value);
export const parseMemoryBrowse = (value: unknown) => parseValue(memoryBrowseSchema, value);
export const parseMemoryDetail = (value: unknown) =>
  parseValue(z.strictObject({ id: z.string().uuid() }), value);
