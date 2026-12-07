-- One-time seed/promotion for platform Super Admin: mkamrulh1st@gmail.com
INSERT INTO `users` (`id`, `name`, `email`, `email_verified`, `locale`, `is_super_admin`, `is_active`, `must_change_password`, `created_at`, `updated_at`)
VALUES ('01JPLATFORMADMIN0000000001', 'Super Admin', 'mkamrulh1st@gmail.com', 1, 'bn', 1, 1, 1, 1796600000000, 1796600000000)
ON CONFLICT(`email`) DO UPDATE SET `is_super_admin` = 1, `is_active` = 1, `updated_at` = excluded.`updated_at`;
--> statement-breakpoint
INSERT INTO `auth_accounts` (`id`, `account_id`, `provider_id`, `user_id`, `password`, `created_at`, `updated_at`)
SELECT '01JPLATFORMADMINACC0000001', u.`id`, 'credential', u.`id`, '95563b0bb077a7811e8b108abb5c309a:0a17545cdc166b872f9ca8719d3f8ae2cf007c8fee24c652239284226c6e6a3597463dd882c130f56b2aa3d5e599578c7af7b111d8adb3353b2be2dd6881670f', 1796600000000, 1796600000000
FROM `users` u
WHERE u.`email` = 'mkamrulh1st@gmail.com'
  AND NOT EXISTS (
    SELECT 1 FROM `auth_accounts` a WHERE a.`user_id` = u.`id` AND a.`provider_id` = 'credential'
  );
