#!/bin/sh
# Initialisation idempotente de MinIO (exécutée par le service « minio-setup ») :
#  - buckets privés (aucune politique publique) ;
#  - politique d'accès limitée aux objets de ces buckets ;
#  - compte de service dédié à l'API (jamais les identifiants root).
set -eu

mc alias set local "http://minio:9000" "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null

for bucket in $S3_BUCKETS; do
  mc mb --ignore-existing "local/$bucket"
  mc anonymous set none "local/$bucket" >/dev/null
done

resources_objects=""
resources_buckets=""
for bucket in $S3_BUCKETS; do
  resources_objects="$resources_objects\"arn:aws:s3:::$bucket/*\","
  resources_buckets="$resources_buckets\"arn:aws:s3:::$bucket\","
done
resources_objects="${resources_objects%,}"
resources_buckets="${resources_buckets%,}"

cat > /tmp/bureau-api-policy.json <<EOF
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["s3:GetObject", "s3:PutObject", "s3:DeleteObject", "s3:AbortMultipartUpload", "s3:ListMultipartUploadParts"],
      "Resource": [$resources_objects]
    },
    {
      "Effect": "Allow",
      "Action": ["s3:ListBucket", "s3:GetBucketLocation", "s3:ListBucketMultipartUploads"],
      "Resource": [$resources_buckets]
    }
  ]
}
EOF

mc admin policy create local bureau-api /tmp/bureau-api-policy.json >/dev/null
mc admin user add local "$S3_ACCESS_KEY" "$S3_SECRET_KEY" >/dev/null
mc admin policy attach local bureau-api --user "$S3_ACCESS_KEY" >/dev/null 2>&1 || true
echo "MinIO prêt : buckets [$S3_BUCKETS], compte de service « $S3_ACCESS_KEY » (politique bureau-api)."
