export interface AdminMfaEvaluationInput {
  currentLevel: string | null | undefined;
  nextLevel: string | null | undefined;
  enforceAlways?: boolean;
}

export interface AdminMfaEvaluationResult {
  allowed: boolean;
  mfaRequired: boolean;
  reason: string | null;
}

/**
 * Avalia no servidor se uma sessão administrativa satisfaz o nível de garantia MFA (aal2).
 * - Se o admin já possui fator TOTP verificado (nextLevel === 'aal2'), sessão aal1 é SEMPRE bloqueada.
 * - Se ENFORCE_ADMIN_MFA === 'true' (enforceAlways), sessão sem aal2 é bloqueada mesmo sem fator ainda cadastrado.
 */
export function evaluateAdminMfaAccess(
  input: AdminMfaEvaluationInput
): AdminMfaEvaluationResult {
  const current = input.currentLevel || 'aal1';
  const next = input.nextLevel || 'aal1';

  if (next === 'aal2' && current !== 'aal2') {
    return {
      allowed: false,
      mfaRequired: true,
      reason: 'Autenticação em dois fatores (MFA/aal2) obrigatória para ações administrativas.',
    };
  }

  if (input.enforceAlways && current !== 'aal2') {
    return {
      allowed: false,
      mfaRequired: true,
      reason: 'Ative a autenticação em dois fatores (MFA/TOTP) antes de executar ações administrativas.',
    };
  }

  return {
    allowed: true,
    mfaRequired: false,
    reason: null,
  };
}
