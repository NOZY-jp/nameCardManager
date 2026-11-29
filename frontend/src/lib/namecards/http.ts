/** 名刺 API の共通エラー処理（FastAPI と同じ 422 配列形式）。 */
import { unauthorized } from "@/lib/auth/guard";

export {
  queryIssue,
  readJsonBody,
  serviceError,
  type ValidationIssue,
  validationResponse,
  zodIssues,
} from "@/lib/api/http";

export { unauthorized };
