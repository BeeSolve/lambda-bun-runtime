import { z } from "zod";
export const handler = async () => ({ zod: z.string().parse("x") });
