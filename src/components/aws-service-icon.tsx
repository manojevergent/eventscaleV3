import type { SVGProps } from "react";
import { cn } from "@/lib/utils";

// ---------------------------------------------------------------------------
// Cloud service / provider icon set.
//
// Self-contained inline SVG tiles so the icons can be rendered in normal HTML
// (tables, legends, chips, badges) AND nested inside SVG charts (treemaps,
// waterfall labels) without loading external assets.
// ---------------------------------------------------------------------------

type IconVariant = "tinted" | "solid" | "light";

type GlyphName =
  | "ec2"
  | "s3"
  | "rds"
  | "lambda"
  | "dynamodb"
  | "container"
  | "eks"
  | "loadbalancer"
  | "monitor"
  | "globe"
  | "cdn"
  | "notification"
  | "queue"
  | "api"
  | "network"
  | "database"
  | "analytics"
  | "storage"
  | "security"
  | "key"
  | "audit"
  | "config"
  | "cost"
  | "transfer"
  | "receipt"
  | "genai"
  | "search"
  | "message"
  | "identity"
  | "stream"
  | "flow"
  | "user"
  | "generic";

export interface ServiceMeta {
  id: string;
  label: string;
  color: string;
  glyph: GlyphName;
}

export interface ProviderMeta {
  id: string;
  label: string;
  color: string;
  glyph: "aws" | "cloud" | "newrelic" | "kubernetes";
}

const AWS_ORANGE = "#ED7100";
const STORAGE_GREEN = "#3F8624";
const DATABASE_BLUE = "#2E73B8";
const DYNAMO_BLUE = "#2E27AD";
const ANALYTICS_PURPLE = "#8C4FFF";
const MANAGEMENT_PINK = "#E7157B";
const SECURITY_RED = "#DD3522";
const DEVTOOLS_TEAL = "#01A88D";
const COST_GREEN = "#248814";
const GCP_BLUE = "#4285F4";
const AZURE_BLUE = "#0078D4";
const K8S_BLUE = "#326CE5";

interface ServiceRule extends ServiceMeta {
  patterns: RegExp[];
}

const SERVICE_RULES: ServiceRule[] = [
  // --- Containers / Kubernetes ---
  {
    id: "gke",
    label: "Google Kubernetes Engine",
    color: GCP_BLUE,
    glyph: "eks",
    patterns: [/\bgke\b/, /google kubernetes/],
  },
  {
    id: "kubernetes",
    label: "Kubernetes",
    color: K8S_BLUE,
    glyph: "eks",
    patterns: [/\bkubernetes\b/, /\bk8s\b/],
  },
  {
    id: "eks",
    label: "Amazon EKS",
    color: AWS_ORANGE,
    glyph: "eks",
    patterns: [/elastic kubernetes service/, /\beks\b/, /amazoneks/],
  },
  {
    id: "elb",
    label: "Elastic Load Balancing",
    color: ANALYTICS_PURPLE,
    glyph: "loadbalancer",
    patterns: [/elastic load balanc/, /\belb\b/, /\balb\b/, /\bnlb\b/, /application load balancer/, /network load balancer/],
  },
  {
    id: "ecr",
    label: "Amazon ECR",
    color: AWS_ORANGE,
    glyph: "container",
    patterns: [/elastic container registry/, /\becr\b/, /amazonecr/],
  },
  {
    id: "ecs",
    label: "Amazon ECS",
    color: AWS_ORANGE,
    glyph: "container",
    patterns: [/elastic container service/, /\becs\b/, /amazonecs/, /\bfargate\b/],
  },
  {
    id: "ec2",
    label: "Amazon EC2",
    color: AWS_ORANGE,
    glyph: "ec2",
    patterns: [/\bec2\b/, /elastic compute cloud/, /amazonec2/],
  },
  {
    id: "lambda",
    label: "AWS Lambda",
    color: AWS_ORANGE,
    glyph: "lambda",
    patterns: [/\blambda\b/, /awslambda/],
  },
  {
    id: "batch",
    label: "AWS Batch",
    color: AWS_ORANGE,
    glyph: "container",
    patterns: [/aws batch/, /\bbatch\b/],
  },
  {
    id: "beanstalk",
    label: "AWS Elastic Beanstalk",
    color: AWS_ORANGE,
    glyph: "ec2",
    patterns: [/beanstalk/],
  },
  {
    id: "apprunner",
    label: "AWS App Runner",
    color: AWS_ORANGE,
    glyph: "container",
    patterns: [/app runner/],
  },
  {
    id: "lightsail",
    label: "Amazon Lightsail",
    color: AWS_ORANGE,
    glyph: "ec2",
    patterns: [/lightsail/],
  },

  // --- Storage ---
  {
    id: "s3",
    label: "Amazon S3",
    color: STORAGE_GREEN,
    glyph: "s3",
    patterns: [/\bs3\b/, /simple storage service/, /amazons3/],
  },
  {
    id: "ebs",
    label: "Amazon EBS",
    color: STORAGE_GREEN,
    glyph: "storage",
    patterns: [/\bebs\b/, /elastic block store/, /amazonebs/],
  },
  {
    id: "efs",
    label: "Amazon EFS",
    color: STORAGE_GREEN,
    glyph: "storage",
    patterns: [/\befs\b/, /elastic file system/],
  },
  {
    id: "fsx",
    label: "Amazon FSx",
    color: STORAGE_GREEN,
    glyph: "storage",
    patterns: [/\bfsx\b/],
  },
  {
    id: "backup",
    label: "AWS Backup",
    color: STORAGE_GREEN,
    glyph: "storage",
    patterns: [/aws backup/],
  },
  {
    id: "storage",
    label: "Storage",
    color: STORAGE_GREEN,
    glyph: "storage",
    patterns: [/snowball/, /storage gateway/, /glacier/, /^storage$/],
  },

  // --- Databases / analytics ---
  {
    id: "rds",
    label: "Amazon RDS",
    color: DATABASE_BLUE,
    glyph: "rds",
    patterns: [/\brds\b/, /relational database/, /amazonrds/, /\baurora\b/],
  },
  {
    id: "keyspaces",
    label: "Amazon Keyspaces",
    color: DYNAMO_BLUE,
    glyph: "dynamodb",
    patterns: [/\bkeyspaces\b/],
  },
  {
    id: "dynamodb",
    label: "Amazon DynamoDB",
    color: DYNAMO_BLUE,
    glyph: "dynamodb",
    patterns: [/dynamodb/, /\bdynamo\b/],
  },
  {
    id: "elasticache",
    label: "Amazon ElastiCache",
    color: DATABASE_BLUE,
    glyph: "database",
    patterns: [/elasticache/, /\bmemorydb\b/],
  },
  {
    id: "redshift",
    label: "Amazon Redshift",
    color: DATABASE_BLUE,
    glyph: "analytics",
    patterns: [/redshift/],
  },
  {
    id: "documentdb",
    label: "Amazon DocumentDB",
    color: DATABASE_BLUE,
    glyph: "database",
    patterns: [/documentdb/, /document db/],
  },
  {
    id: "neptune",
    label: "Amazon Neptune",
    color: DATABASE_BLUE,
    glyph: "database",
    patterns: [/\bneptune\b/],
  },
  {
    id: "timestream",
    label: "Amazon Timestream",
    color: DATABASE_BLUE,
    glyph: "database",
    patterns: [/\btimestream\b/],
  },
  {
    id: "dms",
    label: "AWS Database Migration Service",
    color: DATABASE_BLUE,
    glyph: "transfer",
    patterns: [/database migration/],
  },
  {
    id: "database",
    label: "Database",
    color: DATABASE_BLUE,
    glyph: "database",
    patterns: [/^database$/],
  },
  {
    id: "bigquery",
    label: "BigQuery",
    color: GCP_BLUE,
    glyph: "analytics",
    patterns: [/bigquery/],
  },
  {
    id: "athena",
    label: "Amazon Athena",
    color: ANALYTICS_PURPLE,
    glyph: "search",
    patterns: [/\bathena\b/],
  },
  {
    id: "glue",
    label: "AWS Glue",
    color: ANALYTICS_PURPLE,
    glyph: "analytics",
    patterns: [/\bglue\b/],
  },
  {
    id: "emr",
    label: "Amazon EMR",
    color: ANALYTICS_PURPLE,
    glyph: "analytics",
    patterns: [/\bemr\b/, /elastic mapreduce/],
  },
  {
    id: "quicksight",
    label: "Amazon QuickSight",
    color: ANALYTICS_PURPLE,
    glyph: "analytics",
    patterns: [/quicksight/],
  },
  {
    id: "lakeformation",
    label: "AWS Lake Formation",
    color: ANALYTICS_PURPLE,
    glyph: "analytics",
    patterns: [/lake formation/],
  },
  {
    id: "opensearch",
    label: "Amazon OpenSearch",
    color: ANALYTICS_PURPLE,
    glyph: "search",
    patterns: [/opensearch/, /elasticsearch/, /cloudsearch/],
  },

  // --- Monitoring / management ---
  {
    id: "cloudwatch",
    label: "Amazon CloudWatch",
    color: MANAGEMENT_PINK,
    glyph: "monitor",
    patterns: [/amazoncloudwatch/, /amazon cloudwatch(?!\s+events)/],
  },
  {
    id: "xray",
    label: "AWS X-Ray",
    color: MANAGEMENT_PINK,
    glyph: "monitor",
    patterns: [/aws\s*x-ray/, /\bx-ray\b/],
  },
  {
    id: "cloudtrail",
    label: "AWS CloudTrail",
    color: MANAGEMENT_PINK,
    glyph: "audit",
    patterns: [/cloudtrail/],
  },
  {
    id: "config",
    label: "AWS Config",
    color: MANAGEMENT_PINK,
    glyph: "config",
    patterns: [/aws config/, /amazon config/],
  },
  {
    id: "ssm",
    label: "AWS Systems Manager",
    color: MANAGEMENT_PINK,
    glyph: "config",
    patterns: [/systems manager/, /\bssm\b/],
  },
  {
    id: "cloudformation",
    label: "AWS CloudFormation",
    color: MANAGEMENT_PINK,
    glyph: "flow",
    patterns: [/cloudformation/],
  },
  {
    id: "servicecatalog",
    label: "AWS Service Catalog",
    color: MANAGEMENT_PINK,
    glyph: "config",
    patterns: [/service catalog/],
  },
  {
    id: "prometheus",
    label: "Amazon Managed Prometheus",
    color: MANAGEMENT_PINK,
    glyph: "monitor",
    patterns: [/prometheus/],
  },
  {
    id: "grafana",
    label: "Amazon Managed Grafana",
    color: MANAGEMENT_PINK,
    glyph: "monitor",
    patterns: [/grafana/],
  },

  // --- Networking / edge ---
  {
    id: "route53",
    label: "Amazon Route 53",
    color: ANALYTICS_PURPLE,
    glyph: "globe",
    patterns: [/route\s*53/, /amazonroute53/],
  },
  {
    id: "cloudfront",
    label: "Amazon CloudFront",
    color: ANALYTICS_PURPLE,
    glyph: "cdn",
    patterns: [/cloudfront/],
  },
  {
    id: "apigateway",
    label: "Amazon API Gateway",
    color: ANALYTICS_PURPLE,
    glyph: "api",
    patterns: [/api gateway/, /apigateway/],
  },
  {
    id: "vpc",
    label: "Amazon VPC",
    color: ANALYTICS_PURPLE,
    glyph: "network",
    patterns: [/\bvpc\b/, /virtual private cloud/, /transit gateway/, /direct connect/, /nat gateway/],
  },
  {
    id: "globalaccelerator",
    label: "AWS Global Accelerator",
    color: ANALYTICS_PURPLE,
    glyph: "cdn",
    patterns: [/global accelerator/],
  },
  {
    id: "datatransfer",
    label: "AWS Data Transfer",
    color: ANALYTICS_PURPLE,
    glyph: "transfer",
    patterns: [/data transfer/, /data-transfer/],
  },

  // --- Messaging / events ---
  {
    id: "sns",
    label: "Amazon SNS",
    color: MANAGEMENT_PINK,
    glyph: "notification",
    patterns: [/\bsns\b/, /simple notification service/, /amazonsns/],
  },
  {
    id: "sqs",
    label: "Amazon SQS",
    color: MANAGEMENT_PINK,
    glyph: "queue",
    patterns: [/\bsqs\b/, /simple queue service/, /amazonsqs/],
  },
  {
    id: "eventbridge",
    label: "Amazon EventBridge",
    color: MANAGEMENT_PINK,
    glyph: "flow",
    patterns: [/eventbridge/, /cloudwatch events/],
  },
  {
    id: "kinesis",
    label: "Amazon Kinesis",
    color: MANAGEMENT_PINK,
    glyph: "stream",
    patterns: [/kinesis/],
  },
  {
    id: "msk",
    label: "Amazon MSK",
    color: MANAGEMENT_PINK,
    glyph: "stream",
    patterns: [/\bmsk\b/, /managed streaming for apache kafka/, /kafka/],
  },
  {
    id: "mq",
    label: "Amazon MQ",
    color: MANAGEMENT_PINK,
    glyph: "message",
    patterns: [/amazon mq/, /rabbitmq/, /active mq/],
  },
  {
    id: "ses",
    label: "Amazon SES",
    color: MANAGEMENT_PINK,
    glyph: "message",
    patterns: [/\bses\b/, /simple email service/, /amazonses/],
  },
  {
    id: "pubsub",
    label: "Cloud Pub/Sub",
    color: GCP_BLUE,
    glyph: "queue",
    patterns: [/pub\/sub/, /\bpubsub\b/],
  },

  // --- Security / identity ---
  {
    id: "kms",
    label: "AWS KMS",
    color: SECURITY_RED,
    glyph: "key",
    patterns: [/\bkms\b/, /key management service/],
  },
  {
    id: "secrets",
    label: "AWS Secrets Manager",
    color: SECURITY_RED,
    glyph: "key",
    patterns: [/secrets manager/],
  },
  {
    id: "acm",
    label: "AWS Certificate Manager",
    color: SECURITY_RED,
    glyph: "key",
    patterns: [/certificate manager/, /\bacm\b/],
  },
  {
    id: "iam",
    label: "AWS IAM",
    color: SECURITY_RED,
    glyph: "identity",
    patterns: [/\biam\b/, /identity and access management/],
  },
  {
    id: "sts",
    label: "AWS STS",
    color: SECURITY_RED,
    glyph: "identity",
    patterns: [/\bsts\b/, /security token service/],
  },
  {
    id: "cognito",
    label: "Amazon Cognito",
    color: SECURITY_RED,
    glyph: "identity",
    patterns: [/cognito/],
  },
  {
    id: "organizations",
    label: "AWS Organizations",
    color: SECURITY_RED,
    glyph: "identity",
    patterns: [/organizations/],
  },
  {
    id: "directoryservice",
    label: "AWS Directory Service",
    color: SECURITY_RED,
    glyph: "identity",
    patterns: [/directory service/],
  },
  {
    id: "paymentcryptography",
    label: "AWS Payment Cryptography",
    color: SECURITY_RED,
    glyph: "key",
    patterns: [/payment cryptography/],
  },
  {
    id: "guardduty",
    label: "Amazon GuardDuty",
    color: SECURITY_RED,
    glyph: "security",
    patterns: [/guardduty/],
  },
  {
    id: "inspector",
    label: "Amazon Inspector",
    color: SECURITY_RED,
    glyph: "security",
    patterns: [/inspector/],
  },
  {
    id: "macie",
    label: "Amazon Macie",
    color: SECURITY_RED,
    glyph: "security",
    patterns: [/macie/],
  },
  {
    id: "shield",
    label: "AWS Shield",
    color: SECURITY_RED,
    glyph: "security",
    patterns: [/\bshield\b/],
  },
  {
    id: "waf",
    label: "AWS WAF",
    color: SECURITY_RED,
    glyph: "security",
    patterns: [/\bwaf\b/, /web application firewall/],
  },
  {
    id: "securityhub",
    label: "AWS Security Hub",
    color: SECURITY_RED,
    glyph: "security",
    patterns: [/security hub/],
  },
  {
    id: "detective",
    label: "Amazon Detective",
    color: SECURITY_RED,
    glyph: "security",
    patterns: [/detective/],
  },
  {
    id: "networkfirewall",
    label: "AWS Network Firewall",
    color: SECURITY_RED,
    glyph: "security",
    patterns: [/network firewall/],
  },

  // --- Cost management ---
  {
    id: "costexplorer",
    label: "AWS Cost Explorer",
    color: COST_GREEN,
    glyph: "cost",
    patterns: [/cost explorer/],
  },
  {
    id: "budgets",
    label: "AWS Budgets",
    color: COST_GREEN,
    glyph: "cost",
    patterns: [/aws budgets/, /^budgets$/],
  },
  {
    id: "costmanagement",
    label: "AWS Cost Management",
    color: COST_GREEN,
    glyph: "cost",
    patterns: [/cost management/, /cost and usage/],
  },
  {
    id: "savingsplans",
    label: "AWS Savings Plans",
    color: COST_GREEN,
    glyph: "cost",
    patterns: [/savings plan/],
  },
  {
    id: "support",
    label: "AWS Support",
    color: DATABASE_BLUE,
    glyph: "generic",
    patterns: [/aws support/, /\bsupport\b/],
  },
  {
    id: "tax",
    label: "Tax",
    color: "#64748B",
    glyph: "receipt",
    patterns: [/\btax\b/],
  },

  // --- AI / GenAI ---
  {
    id: "bedrock",
    label: "Amazon Bedrock",
    color: DEVTOOLS_TEAL,
    glyph: "genai",
    patterns: [/bedrock/],
  },
  {
    id: "sagemaker",
    label: "Amazon SageMaker",
    color: DEVTOOLS_TEAL,
    glyph: "genai",
    patterns: [/sagemaker/],
  },
  {
    id: "aiservices",
    label: "AWS AI Services",
    color: DEVTOOLS_TEAL,
    glyph: "genai",
    patterns: [/comprehend/, /\bpolly\b/, /rekognition/, /textract/, /transcribe/, /\blex\b/, /kendra/, /personalize/, /\btranslate\b/],
  },

  // --- Developer tools / integration ---
  {
    id: "codebuild",
    label: "AWS CodeBuild",
    color: DEVTOOLS_TEAL,
    glyph: "flow",
    patterns: [/codebuild/],
  },
  {
    id: "codepipeline",
    label: "AWS CodePipeline",
    color: DEVTOOLS_TEAL,
    glyph: "flow",
    patterns: [/codepipeline/],
  },
  {
    id: "codecommit",
    label: "AWS CodeCommit",
    color: DEVTOOLS_TEAL,
    glyph: "flow",
    patterns: [/codecommit/],
  },
  {
    id: "codedeploy",
    label: "AWS CodeDeploy",
    color: DEVTOOLS_TEAL,
    glyph: "flow",
    patterns: [/codedeploy/],
  },
  {
    id: "amplify",
    label: "AWS Amplify",
    color: DEVTOOLS_TEAL,
    glyph: "flow",
    patterns: [/amplify/],
  },
  {
    id: "appsync",
    label: "AWS AppSync",
    color: DEVTOOLS_TEAL,
    glyph: "api",
    patterns: [/appsync/],
  },
  {
    id: "stepfunctions",
    label: "AWS Step Functions",
    color: DEVTOOLS_TEAL,
    glyph: "flow",
    patterns: [/step functions/],
  },
  {
    id: "swf",
    label: "Amazon Simple Workflow Service",
    color: DEVTOOLS_TEAL,
    glyph: "flow",
    patterns: [/simple workflow service/],
  },
  {
    id: "cloudshell",
    label: "AWS CloudShell",
    color: DEVTOOLS_TEAL,
    glyph: "config",
    patterns: [/cloudshell/],
  },
  {
    id: "datazone",
    label: "Amazon DataZone",
    color: ANALYTICS_PURPLE,
    glyph: "analytics",
    patterns: [/datazone/],
  },

  // --- End-user computing ---
  {
    id: "workspaces",
    label: "Amazon WorkSpaces",
    color: ANALYTICS_PURPLE,
    glyph: "user",
    patterns: [/workspaces/],
  },
  {
    id: "connect",
    label: "Amazon Connect",
    color: ANALYTICS_PURPLE,
    glyph: "user",
    patterns: [/amazon connect/],
  },

  // --- GCP / generic compute ---
  {
    id: "gce",
    label: "Google Compute Engine",
    color: GCP_BLUE,
    glyph: "ec2",
    patterns: [/compute engine/, /\bgce\b/],
  },
  {
    id: "gcs",
    label: "Google Cloud Storage",
    color: GCP_BLUE,
    glyph: "s3",
    patterns: [/google cloud storage/, /\bgcs\b/],
  },
  {
    id: "cloudsql",
    label: "Google Cloud SQL",
    color: GCP_BLUE,
    glyph: "rds",
    patterns: [/cloud sql/],
  },
  {
    id: "cloudrun",
    label: "Google Cloud Run",
    color: GCP_BLUE,
    glyph: "container",
    patterns: [/cloud run/, /cloud functions/],
  },

  // --- Generic categories (legacy labels in some views) ---
  {
    id: "generic-compute",
    label: "Compute",
    color: AWS_ORANGE,
    glyph: "ec2",
    patterns: [/^compute$/],
  },
  {
    id: "generic-streaming",
    label: "Streaming",
    color: MANAGEMENT_PINK,
    glyph: "stream",
    patterns: [/^streaming$/, /^stream$/],
  },
  {
    id: "generic-ai",
    label: "AI / LLM",
    color: DEVTOOLS_TEAL,
    glyph: "genai",
    patterns: [/^ai\s*\/?\s*llm$/, /^ai$/],
  },
];

export function resolveAwsService(input?: string | null): ServiceMeta | null {
  const raw = String(input ?? "").trim();
  if (!raw) return null;
  const lower = raw.toLowerCase();
  for (const rule of SERVICE_RULES) {
    if (rule.patterns.some((re) => re.test(lower))) {
      return { id: rule.id, label: rule.label, color: rule.color, glyph: rule.glyph };
    }
  }
  if (/^azure\b/i.test(raw)) {
    return { id: "azure-generic", label: raw, color: AZURE_BLUE, glyph: "generic" };
  }
  if (/^(amazon|aws)(\b|[a-z])/i.test(raw)) {
    return { id: "aws-generic", label: raw.replace(/^AWS\s+/i, ""), color: AWS_ORANGE, glyph: "generic" };
  }
  return null;
}

const PROVIDER_RULES: Array<ProviderMeta & { patterns: RegExp[] }> = [
  {
    id: "aws",
    label: "Amazon Web Services",
    color: "#FF9900",
    glyph: "aws",
    patterns: [/\baws\b/, /amazon web services/, /amazonaws/],
  },
  {
    id: "gcp",
    label: "Google Cloud",
    color: GCP_BLUE,
    glyph: "cloud",
    patterns: [/\bgcp\b/, /google cloud/],
  },
  {
    id: "azure",
    label: "Microsoft Azure",
    color: AZURE_BLUE,
    glyph: "cloud",
    patterns: [/\bazure\b/, /microsoft cloud/],
  },
  {
    id: "newrelic",
    label: "New Relic",
    color: "#00A86B",
    glyph: "newrelic",
    patterns: [/new\s*relic/, /newrelic/],
  },
  {
    id: "kubernetes",
    label: "Kubernetes",
    color: K8S_BLUE,
    glyph: "kubernetes",
    patterns: [/\bkubernetes\b/, /\bk8s\b/],
  },
];

export function resolveProvider(input?: string | null): ProviderMeta | null {
  const raw = String(input ?? "").trim();
  if (!raw) return null;
  const lower = raw.toLowerCase();
  for (const rule of PROVIDER_RULES) {
    if (rule.patterns.some((re) => re.test(lower))) {
      return { id: rule.id, label: rule.label, color: rule.color, glyph: rule.glyph };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Glyphs (drawn inside a 24x24 viewBox)
// ---------------------------------------------------------------------------

function ServiceGlyph({ glyph, color }: { glyph: GlyphName; color: string }) {
  const stroke = {
    stroke: color,
    strokeWidth: 1.7,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    fill: "none",
  };
  switch (glyph) {
    case "ec2":
      return (
        <g {...stroke}>
          <rect x="6" y="6" width="12" height="12" rx="2" />
          <rect x="9.5" y="9.5" width="5" height="5" rx="0.8" fill={color} stroke="none" />
          <path d="M9 3v3M12 3v3M15 3v3M9 18v3M12 18v3M15 18v3M3 9h3M3 12h3M3 15h3M18 9h3M18 12h3M18 15h3" />
        </g>
      );
    case "s3":
      return (
        <g {...stroke}>
          <path d="M6.5 8h11l-1.2 9.2a1.8 1.8 0 0 1-1.8 1.6H9.5a1.8 1.8 0 0 1-1.8-1.6L6.5 8z" />
          <path d="M5.8 8h12.4M10 11.5h4" />
        </g>
      );
    case "rds":
    case "database":
      return (
        <g {...stroke}>
          <ellipse cx="12" cy="7" rx="6" ry="2.4" />
          <path d="M6 7v5c0 1.3 2.7 2.4 6 2.4s6-1.1 6-2.4V7" />
          <path d="M6 12v5c0 1.3 2.7 2.4 6 2.4s6-1.1 6-2.4v-5" />
        </g>
      );
    case "lambda":
      return (
        <g fill={color}>
          <path d="M7 6h2.7l5.4 12h-2.7L7 6z" />
          <path d="M13.2 11.7L15.9 6h2.7l-2.7 5.7h-2.7z" />
        </g>
      );
    case "dynamodb":
      return (
        <g {...stroke}>
          <rect x="5.5" y="5.5" width="13" height="13" rx="2" />
          <path d="M5.5 10h13M5.5 14h13" />
          <path d="M12.6 7.3l-2.2 3.1h2.2l-1.1 3.2" strokeWidth="1.4" />
        </g>
      );
    case "container":
      return (
        <g {...stroke}>
          <rect x="5" y="6" width="14" height="3.6" rx="1" />
          <rect x="5" y="10.2" width="14" height="3.6" rx="1" />
          <rect x="5" y="14.4" width="14" height="3.6" rx="1" />
        </g>
      );
    case "eks":
      return (
        <g {...stroke}>
          <path d="M12 4.2l6.4 3.7v8.2L12 19.8l-6.4-3.7V7.9L12 4.2z" />
          <circle cx="12" cy="12" r="2.1" />
          <path d="M12 6.6v3.3M12 14.1v3.3M7.2 9.4l2.8 1.5M14 13.1l2.8 1.5M16.8 9.4L14 10.9M10 13.1l-2.8 1.5" strokeWidth="1.3" />
        </g>
      );
    case "loadbalancer":
      return (
        <g {...stroke}>
          <circle cx="12" cy="5.5" r="2" />
          <circle cx="6" cy="17.5" r="2" />
          <circle cx="18" cy="17.5" r="2" />
          <path d="M10.6 7.2L7.3 15.7M13.4 7.2l3.3 8.5" />
          <circle cx="12" cy="12" r="1.2" fill={color} stroke="none" />
          <path d="M9.2 12h5.6" opacity="0.65" />
        </g>
      );
    case "monitor":
      return (
        <g {...stroke}>
          <rect x="4.5" y="5.5" width="15" height="11" rx="2" />
          <path d="M8 19h8M12 16.5V19" />
          <path d="M7.5 13l2.5-3 2 2 3-4" />
        </g>
      );
    case "globe":
    case "cdn":
      return (
        <g {...stroke}>
          <circle cx="12" cy="12" r="7" />
          <ellipse cx="12" cy="12" rx="3" ry="7" />
          <path d="M5 12h14M6.5 8h11M6.5 16h11" />
        </g>
      );
    case "notification":
      return (
        <g {...stroke}>
          <path d="M5 10v4h3l6 3.5V6.5L8 10H5z" />
          <path d="M17 9.5c1 .8 1.5 1.7 1.5 2.5s-.5 1.7-1.5 2.5" />
        </g>
      );
    case "queue":
      return (
        <g {...stroke}>
          <rect x="5" y="6.5" width="14" height="3.2" rx="1" />
          <rect x="5" y="10.4" width="14" height="3.2" rx="1" />
          <rect x="5" y="14.3" width="14" height="3.2" rx="1" />
        </g>
      );
    case "api":
      return (
        <g {...stroke}>
          <path d="M8.5 7L5 12l3.5 5M15.5 7L19 12l-3.5 5" />
          <path d="M10.2 9.5l1.8 5 1.8-5" />
        </g>
      );
    case "network":
      return (
        <g {...stroke}>
          <rect x="4.5" y="4.5" width="15" height="15" rx="3" strokeDasharray="2.5 2" />
          <circle cx="9" cy="9" r="1.6" fill={color} stroke="none" />
          <circle cx="15" cy="15" r="1.6" fill={color} stroke="none" />
          <path d="M10.2 10.1l3.6 3.8" />
        </g>
      );
    case "analytics":
      return (
        <g {...stroke}>
          <path d="M5 18h14" />
          <rect x="7" y="12" width="2.5" height="6" rx="0.6" />
          <rect x="11" y="8.5" width="2.5" height="9.5" rx="0.6" />
          <rect x="15" y="5.5" width="2.5" height="12.5" rx="0.6" />
        </g>
      );
    case "storage":
      return (
        <g {...stroke}>
          <rect x="5" y="6" width="14" height="12" rx="2" />
          <path d="M5 11h14" />
          <circle cx="8" cy="14.5" r="1" fill={color} stroke="none" />
          <path d="M11.5 14.5h4.5" />
        </g>
      );
    case "security":
      return (
        <g {...stroke}>
          <path d="M12 4.5l6 2.2v5c0 3.6-2.4 6.2-6 7.8-3.6-1.6-6-4.2-6-7.8v-5l6-2.2z" />
          <path d="M9.2 12l2 2 3.8-4" />
        </g>
      );
    case "key":
      return (
        <g {...stroke}>
          <circle cx="8.5" cy="15" r="3" />
          <path d="M10.8 12.8L18 5.6M15.5 8.1l2 2M13.3 10.3l2 2" />
        </g>
      );
    case "audit":
      return (
        <g {...stroke}>
          <rect x="5.5" y="4.5" width="13" height="15" rx="2" />
          <path d="M8.5 8.5h7M8.5 12h7M8.5 15.5h4" />
        </g>
      );
    case "config":
      return (
        <g {...stroke}>
          <rect x="5" y="5" width="14" height="14" rx="2" />
          <path d="M8 9.5l1.5 1.5L12 8.5M8 14.5l1.5 1.5 2.5-2.5M14 9.5h2.5M14 14.5h2.5" />
        </g>
      );
    case "cost":
      return (
        <g {...stroke}>
          <circle cx="12" cy="12" r="7" />
          <path d="M14.8 9.3c-.5-.9-1.5-1.4-2.8-1.4-1.6 0-2.8.8-2.8 2.1 0 2.8 5.6 1.4 5.6 4.2 0 1.3-1.2 2.1-2.8 2.1-1.3 0-2.4-.5-2.9-1.5M12 6.5v11" />
        </g>
      );
    case "transfer":
      return (
        <g {...stroke}>
          <path d="M7 8.5h9M13 5.5l3 3-3 3M17 15.5H8M11 12.5l-3 3 3 3" />
        </g>
      );
    case "receipt":
      return (
        <g {...stroke}>
          <path d="M6.5 5h11v14l-2-1.5-1.8 1.5-1.7-1.5L12 19l-1.7-1.5L8.5 19l-2-1.5V5z" />
          <path d="M9 9h6M9 12.5h6" />
        </g>
      );
    case "genai":
      return (
        <g {...stroke}>
          <path d="M12 4.5l1.6 4.2 4.4 1.3-4.4 1.5L12 15.5l-1.6-4-4.4-1.5 4.4-1.3L12 4.5z" />
          <path d="M18 15l.7 1.8 1.8.7-1.8.7L18 20l-.7-1.8-1.8-.7 1.8-.7L18 15z" />
        </g>
      );
    case "search":
      return (
        <g {...stroke}>
          <circle cx="10.5" cy="10.5" r="5" />
          <path d="M14.2 14.2L19 19" />
        </g>
      );
    case "message":
      return (
        <g {...stroke}>
          <rect x="4.5" y="6" width="15" height="11" rx="2" />
          <path d="M5.5 7.5L12 12.5l6.5-5" />
        </g>
      );
    case "identity":
      return (
        <g {...stroke}>
          <circle cx="12" cy="8" r="3" />
          <path d="M6.5 19c.6-3.1 2.6-4.8 5.5-4.8s4.9 1.7 5.5 4.8" />
        </g>
      );
    case "stream":
      return (
        <g {...stroke}>
          <path d="M5 8c2-1.5 4-1.5 6 0s4 1.5 8 0M5 12c2-1.5 4-1.5 6 0s4 1.5 8 0M5 16c2-1.5 4-1.5 6 0s4 1.5 8 0" />
        </g>
      );
    case "flow":
      return (
        <g {...stroke}>
          <circle cx="6" cy="12" r="2" />
          <circle cx="18" cy="7" r="2" />
          <circle cx="18" cy="17" r="2" />
          <path d="M8 11l8-3M8 13l8 3" />
        </g>
      );
    case "user":
      return (
        <g {...stroke}>
          <circle cx="12" cy="8" r="3" />
          <path d="M6.5 19c.6-3.1 2.6-4.8 5.5-4.8s4.9 1.7 5.5 4.8" />
        </g>
      );
    case "generic":
    default:
      return (
        <g {...stroke}>
          <path d="M7 17.5h9.5a3.5 3.5 0 0 0 .8-6.9A5.5 5.5 0 0 0 6.7 9.7 4 4 0 0 0 7 17.5z" />
        </g>
      );
  }
}

function ProviderGlyph({ glyph, color }: { glyph: ProviderMeta["glyph"]; color: string }) {
  const stroke = {
    stroke: color,
    strokeWidth: 1.8,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    fill: "none",
  };
  switch (glyph) {
    case "aws":
      return (
        <g {...stroke}>
          <path d="M5 14.2c3.8 2.8 10.2 2.8 14 0" />
          <path d="M16.8 12.8l2.4 1.4-1.2 2.4" />
          <path d="M7.2 10.7c2.8 1.4 6.8 1.4 9.6 0" opacity="0.55" />
        </g>
      );
    case "newrelic":
      return (
        <g {...stroke}>
          <path d="M5 15.5c2.8-5.8 5.3-8.5 8-8.5s4.5 2.3 6 7" />
          <path d="M7.5 17.5c2.1-3.4 3.8-5 5.5-5s3 1.3 4.3 4.2" opacity="0.6" />
        </g>
      );
    case "kubernetes":
      return (
        <g {...stroke}>
          <path d="M12 4.5l6.5 3.75v7.5L12 19.5l-6.5-3.75v-7.5L12 4.5z" />
          <circle cx="12" cy="12" r="2" />
          <path d="M12 6.5v3.5M12 14v3.5M7.5 9.5l3 1.7M13.5 12.8l3 1.7M16.5 9.5l-3 1.7M10.5 12.8l-3 1.7" strokeWidth="1.2" />
        </g>
      );
    case "cloud":
    default:
      return (
        <g {...stroke}>
          <path d="M7 17.5h9.5a3.5 3.5 0 0 0 .8-6.9A5.5 5.5 0 0 0 6.7 9.7 4 4 0 0 0 7 17.5z" />
        </g>
      );
  }
}

// ---------------------------------------------------------------------------
// SVG tile + public components
// ---------------------------------------------------------------------------

interface IconBaseProps extends Omit<SVGProps<SVGSVGElement>, "children"> {
  size?: number;
  variant?: IconVariant;
  className?: string;
  x?: number;
  y?: number;
}

function tileColors(color: string, variant: IconVariant) {
  if (variant === "solid") {
    return { fg: "#ffffff", bg: color, bgOpacity: 1, border: color, borderOpacity: 1 };
  }
  if (variant === "light") {
    return { fg: color, bg: "#ffffff", bgOpacity: 0.94, border: "#ffffff", borderOpacity: 0.65 };
  }
  return { fg: color, bg: color, bgOpacity: 0.13, border: color, borderOpacity: 0.28 };
}

export function AwsServiceIcon({
  service,
  size = 20,
  variant = "tinted",
  className,
  x,
  y,
  ...rest
}: IconBaseProps & { service?: string | null }) {
  const meta = resolveAwsService(service);
  if (!meta) return null;
  const c = tileColors(meta.color, variant);
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      x={x}
      y={y}
      className={cn("shrink-0", className)}
      role="img"
      aria-label={meta.label}
      {...rest}
    >
      <title>{meta.label}</title>
      <rect x="0.75" y="0.75" width="22.5" height="22.5" rx="6" fill={c.bg} fillOpacity={c.bgOpacity} stroke={c.border} strokeOpacity={c.borderOpacity} strokeWidth="1" />
      <ServiceGlyph glyph={meta.glyph} color={c.fg} />
    </svg>
  );
}

export function AwsServiceLabel({
  service,
  className,
  iconSize = 16,
  textClassName,
}: {
  service?: string | null;
  className?: string;
  iconSize?: number;
  textClassName?: string;
}) {
  const meta = resolveAwsService(service);
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1.5", className)}>
      {meta ? <AwsServiceIcon service={service} size={iconSize} /> : null}
      <span className={cn("truncate", textClassName)}>{service || ""}</span>
    </span>
  );
}

export function ProviderIcon({
  provider,
  size = 20,
  variant = "tinted",
  className,
  x,
  y,
  ...rest
}: IconBaseProps & { provider?: string | null }) {
  const meta = resolveProvider(provider);
  if (!meta) return null;
  const c = tileColors(meta.color, variant);
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      x={x}
      y={y}
      className={cn("shrink-0", className)}
      role="img"
      aria-label={meta.label}
      {...rest}
    >
      <title>{meta.label}</title>
      <rect x="0.75" y="0.75" width="22.5" height="22.5" rx="6" fill={c.bg} fillOpacity={c.bgOpacity} stroke={c.border} strokeOpacity={c.borderOpacity} strokeWidth="1" />
      <ProviderGlyph glyph={meta.glyph} color={c.fg} />
    </svg>
  );
}
