import pino from "pino";
/** Never log message text: log ids and counts. */
export const createLogger = (name: string, level = "info") => pino({ name, level });
export type Logger = pino.Logger;
