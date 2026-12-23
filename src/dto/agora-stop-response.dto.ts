export class AgoraStopResponseDto {
    cname: string;
    resourceId: string;
    sid: string;
    /** With HTTP 206: 435 when nothing was recorded. */
    code?: number;
    serverResponse?: {
        fileList?: { fileName: string, trackType: string, uid: string }[];
    }
}