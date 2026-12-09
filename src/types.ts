export interface LegalRow {
  folder_id: string;              // १. Folder ID
  subfolder_id: string;           // २. Subfolder ID
  folder_name: string;            // ३. Folder Name
  subfolder_name: string;         // ४. Subfolder Name
  section_id: string;             // ५. धारा/दफा/नियम/निर्देशन/बुँदा ID
  title_name: string;             // ६. धारा/दफा/नियम/निर्देशन/बुँदा Title Name
  title_page: string;             // ७. Title Page
  anusuchi_id: string;            // ८. अनुसूची ID
  anusuchi_title: string;         // ९. अनुसूची Title
  anusuchi_print_page: string;    // १०. अनुसूची Print Page
  pdf_name: string;               // PDF Name
  pdf_path: string;               // PDF Path
  type?: string;                  // धारा | दफा | नियम | निर्देशन | बुँदा | अनुसूची | महल | संशोधन
  legal_style?: 'bold_and_underline' | 'underline_only' | 'bold_only' | 'regular';
  sn?: string;
  order_index?: number;
}

export interface DocumentBaselineCoverage {
  pdfReady: boolean;
  dafaReady: boolean;
  updafaReady: boolean;
  cleanDafas: number;
  cleanUpdafas: number;
  totalRows: number;
  pendingDafas: number;
  pendingUpdafas: number;
  updafaScanStatus: UpdafaScanStatus;
  detectedUpdafas: number;
  completedDetectedUpdafas: number;
  pendingDetectedUpdafas: number;
  sectionsWithUpdafas: number;
  isComplete: boolean;
  isPartial: boolean;
}

export interface DocumentSummary {
  path: string;
  folderId: string;
  folderName: string;
  subfolderId: string;
  subfolderName: string;
  filename: string;
  size: number;
  category: string;
  totalSections: number;
  totalSchedules: number;
  totalRows: number;
  baselineCoverage?: DocumentBaselineCoverage;
}

export type PdfSummaryMode = 'executive' | 'sections' | 'compliance' | 'page_range';
export type PdfSummaryLanguage = 'ne' | 'en' | 'bilingual';

export interface PdfSummaryRequest {
  pdfPath: string;
  mode?: PdfSummaryMode;
  language?: PdfSummaryLanguage;
  startPage?: number;
  endPage?: number;
  customQuestion?: string;
  useFastFallback?: boolean;
  userApiKey?: string;
  preferredModel?: string;
  preferredVertexai?: boolean;
  allowServerKey?: boolean;
}

export interface PdfSummarySectionItem {
  reference: string;
  title: string;
  summary: string;
  page: string;
}

export interface PdfSummaryResult {
  documentTitle: string;
  overview: string;
  keyPoints: string[];
  importantSections: PdfSummarySectionItem[];
  complianceAndDeadlines: string[];
  schedulesOverview: string[];
  customAnswer?: string;
  totalPages: number;
  analyzedRange: string;
  inputMethod: 'pdf-multimodal' | 'files-api' | 'text-extracted';
  modelUsed: string;
}

export interface StoredPdfSummaryRecord extends PdfSummaryResult {
  docId: string;
  isPublic: boolean;
  pdfPath: string;
  pdfName: string;
  folderId: string;
  folderName: string;
  mode: PdfSummaryMode;
  language: PdfSummaryLanguage;
  fileSizeBytes: number;
  updatedByUid: string;
  createdAt?: any;
  updatedAt?: any;
}

export interface UpdafaSummaryItem {
  label: string;
  title?: string;
  summaryNepali: string;
  obligations?: string[];
}

export interface DafaSummaryItem {
  docId: string;
  pdfPath: string;
  pdfName: string;
  folderId: string;
  sectionId: string;
  titleName: string;
  titlePage: string;
  recordType: string;
  anusuchiId: string;
  anusuchiTitle: string;
  summaryNepali: string;
  keyObligations: string[];
  updafaSummary?: string;
  updafaItems?: UpdafaSummaryItem[];
  modelUsed: string;
}

export interface StoredDafaSummaryRecord extends DafaSummaryItem {
  isPublic: boolean;
  updatedByUid: string;
  createdAt?: any;
  updatedAt?: any;
}

export type ChatTaskMode = 'general' | 'deep' | 'complex' | 'fast';

export interface GroundingSource {
  title: string;
  uri: string;
}

export interface LegalChatMessage {
  id: string;
  role: 'user' | 'model';
  text: string;
  createdAt: string;
  taskMode?: ChatTaskMode;
  modelUsed?: string;
  requestedModel?: string;
  usedFallback?: boolean;
  groundingSources?: GroundingSource[];
  searchQueries?: string[];
}

export type PdfSubmissionType = 'new_version' | 'new_pdf';
export type PdfSubmissionStatus = 'pending' | 'approved' | 'rejected';

export interface PdfSubmissionRecord {
  submissionId: string;
  folderId: string;
  folderName: string;
  subfolderName: string;
  pdfName: string;
  targetPdfPath: string;
  lawTitle: string;
  amendmentLabel: string;
  issueDateBs: string;
  submissionType: PdfSubmissionType;
  stagingId: string;
  fileSizeBytes: number;
  totalPages: number;
  status: PdfSubmissionStatus;
  submittedByUid: string;
  submitterDisplayName: string;
  reviewNote: string;
  reviewedByUid: string;
  repoSynced: boolean;
  githubPushed?: boolean;
  hasHeadingScreenshot?: boolean;
  headingScreenshotMime?: string;
  createdAt?: any;
  updatedAt?: any;
}

export type OfficialAgencyId = 'lawcommission' | 'mudran' | 'supremecourt';

export interface OfficialQuickLink {
  label: string;
  url: string;
}

export interface OfficialPdfLinkItem {
  id: string;
  agencyId: OfficialAgencyId;
  agencyName: string;
  title: string;
  url: string;
  isNew: boolean;
  firstSeenAt: string;
}

export interface OfficialAgencyMonitorStatus {
  agencyId: OfficialAgencyId;
  agencyName: string;
  subtitle: string;
  portalUrl: string;
  quickLinks: OfficialQuickLink[];
  reachable: boolean;
  statusNote: string;
  pdfs: OfficialPdfLinkItem[];
  newCount: number;
}

export interface OfficialSourcesMonitorResponse {
  checkedAtIso: string;
  totalNewOfficialPdfs: number;
  agencies: OfficialAgencyMonitorStatus[];
}

export interface GitHubRepoPdfDiffItem {
  id: string;
  path: string;
  filename: string;
  folderName: string;
  subfolderName: string;
  sha: string;
  size: number;
  changeType: 'added' | 'modified';
  isSyncedInPortal: boolean;
}

export interface ApprovedRepoDocumentEntry extends DocumentSummary {
  submissionId?: string;
  submissionType?: PdfSubmissionType;
  amendmentLabel?: string;
  issueDateBs?: string;
  approvedAtIso?: string;
  sourceUrl?: string;
  repoSynced?: boolean;
  githubPushed?: boolean;
  githubSha?: string;
}

export interface ExternalAiModalTarget {
  pdfName: string;
  pdfPath?: string;
  folderId?: string;
  folderName?: string;
  subfolderName?: string;
  sourceUrl?: string;
  sourceLabel?: string;
  amendmentLabel?: string;
  issueDateBs?: string;
}

export type UpdafaScanStatus = 'extracted' | 'ocr-needed' | 'partial-ai' | 'unscanned';

export interface SectionUpdafaCountEntry {
  sectionKey: string;
  sectionId: string;
  titlePage: string;
  updafaCount: number;
  labels: string[];
  source: 'pdf-text' | 'saved-ai' | 'single-clause' | 'ocr-pending';
}

export interface PdfUpdafaInventoryRecord {
  docKey: string;
  pdfPath: string;
  pdfName: string;
  folderId: string;
  folderName: string;
  totalPages: number;
  totalSections: number;
  sectionsWithUpdafas: number;
  singleParagraphSections: number;
  totalDetectedUpdafas: number;
  scanStatus: UpdafaScanStatus;
  scanNote?: string;
  perSectionCounts: Record<string, SectionUpdafaCountEntry>;
  updatedAt: string;
}

export interface SabdakoshEntry {
  id: string;
  word: string;
  romanized?: string;
  englishTerm?: string;
  meaningNepali: string;
  category?: string;
  referenceLaw?: string;
  pdfName?: string;
  pdfPath?: string;
  page?: string;
  examples?: string[];
  updatedByUid?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface SabdakoshDataset {
  updatedAt: string;
  source: string;
  totalEntries: number;
  sourcePdfName?: string;
  sourcePdfPath?: string;
  entries: SabdakoshEntry[];
}

