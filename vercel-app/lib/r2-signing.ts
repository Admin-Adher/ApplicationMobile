import { AwsClient } from 'aws4fetch';

// Server only. Sign private profile requests with the existing R2 credentials.
export function r2Client(): AwsClient {
  return new AwsClient({
    accessKeyId: process.env.R2_ACCESS_KEY_ID?.trim() ?? '',
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY?.trim() ?? '',
    service: 's3',
    region: 'auto',
  });
}
