import { AwsClient } from 'aws4fetch';

// Shared by private reads and the operator-only copy tool. Keep a single
// credential source and signing interface for both server entry points.
export function r2Client(): AwsClient {
  return new AwsClient({
    accessKeyId: process.env.R2_ACCESS_KEY_ID?.trim() ?? '',
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY?.trim() ?? '',
    service: 's3',
    region: 'auto',
  });
}
