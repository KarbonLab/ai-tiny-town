declare module 'node:http' {
    export interface IncomingMessage {
        method?: string;
        url?: string;
        headers: Record<string, string | string[] | undefined>;
        on(event: string, listener: (value?: unknown) => void): this;
        destroy(): void;
    }

    export interface ServerResponse {
        statusCode: number;
        writableEnded: boolean;
        writeHead(statusCode: number, headers?: Record<string, string | number>): this;
        end(body?: string): this;
    }

    export interface Server {
        listen(port: number, hostname: string, callback?: () => void): this;
        on(event: 'error', listener: (error: Error) => void): this;
    }

    export function createServer(
        requestListener: (req: IncomingMessage, res: ServerResponse) => void
    ): Server;
}
