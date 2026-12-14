import type { DeleteMode, TextNormalization } from "./enums.js";

/** Engine-wide settings (C#: CrudEngineOptions). */
export interface CrudEngineOptions {
  /** Turn on tenant handling (C#: UseMultiTenancy). Without it every page reads as not tenant-scoped. */
  multiTenancy: boolean;
  /** The entity property holding the tenant (C# default TenantId). */
  tenantProperty: string;
  /** The entity's soft-delete flag (C# default IsDeleted). */
  softDeleteFlag: string;
  /** Delete mode for pages left on "auto". "auto" means soft when the entity has the flag. */
  defaultDeleteMode: DeleteMode;
  defaultPageSize: number;
  maxPageSize: number;
  /** Ignore case in text search unless a property says otherwise. */
  caseInsensitiveText: boolean;
  /** Text normalization unless a property says otherwise. */
  textNormalization: Exclude<TextNormalization, "default">;
  /**
   * Check permissions inside the service, not only in the HTTP layer. C# defaults to false (its controllers check);
   * this port defaults to true so code that calls the service directly is also deny-by-default.
   */
  enforcePermissionsInService: boolean;
  /** Purge needs crud:{page}:purge exactly; wildcards don't grant it. */
  purgeNeedsExplicitPermission: boolean;
  /** Names of the audit fields on entities (C# IFullAudited). Fields the entity lacks are skipped. */
  auditFields: {
    createdAt: string; createdBy: string; modifiedAt: string; modifiedBy: string; deletedAt: string; deletedBy: string;
  };
}

export const defaultOptions: CrudEngineOptions = {
  multiTenancy: false,
  tenantProperty: "tenantId",
  softDeleteFlag: "isDeleted",
  defaultDeleteMode: "auto",
  defaultPageSize: 20,
  maxPageSize: 100,
  caseInsensitiveText: false,
  textNormalization: "none",
  enforcePermissionsInService: true,
  purgeNeedsExplicitPermission: true,
  auditFields: {
    createdAt: "createdAt", createdBy: "createdBy", modifiedAt: "modifiedAt",
    modifiedBy: "modifiedBy", deletedAt: "deletedAt", deletedBy: "deletedBy",
  },
};
