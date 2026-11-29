/** API のサービス層が投げるエラー（FastAPI の HTTPException 相当）。 */
export class ServiceError extends Error {
  constructor(
    public status: number,
    public detail: string,
  ) {
    super(detail);
    this.name = "ServiceError";
  }
}
