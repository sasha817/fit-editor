declare module '@garmin/fitsdk' {
  export class Stream {
    static fromBuffer(buffer: Buffer): any;
    static fromByteArray(bytes: number[]): any;
  }

  export class Decoder {
    constructor(stream: any);
    static isFIT(stream: any): boolean;
    isFIT(): boolean;
    checkIntegrity(): boolean;
    read(options?: any): { messages: any; errors: any };
  }

  export class Encoder {
    constructor(options?: any);
    onMesg(mesgNum: number, message: any): void;
    close(): Uint8Array;
  }

  export class Profile {
    static MesgNum: Record<string, number>;
  }
}
