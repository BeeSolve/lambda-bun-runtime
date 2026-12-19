export const mode = process.env.NODE_ENV;
export const handler = async () => ({ statusCode: 200, body: String(mode) });
