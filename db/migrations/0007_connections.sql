-- Clinic connections for API call blocks (external API flow, phase 1).
-- The credential is stored encrypted (AES-256-GCM, key in the CONNECTION_SECRET_KEY
-- app setting); it is never returned by the API or written to logs.
CREATE TABLE studio.connections (
  id           UNIQUEIDENTIFIER NOT NULL,
  tenant_id    UNIQUEIDENTIFIER NOT NULL,
  name         NVARCHAR(120)    NOT NULL,
  base_url     NVARCHAR(500)    NOT NULL,
  auth_type    NVARCHAR(20)     NOT NULL CONSTRAINT df_conn_auth DEFAULT N'none',
  auth_name    NVARCHAR(100)    NULL,
  auth_in      NVARCHAR(10)     NOT NULL CONSTRAINT df_conn_auth_in DEFAULT N'header',
  username     NVARCHAR(200)    NULL,
  secret_enc   NVARCHAR(MAX)    NULL,
  headers      NVARCHAR(MAX)    NOT NULL CONSTRAINT df_conn_headers DEFAULT N'{}',
  timeout_ms   INT              NOT NULL CONSTRAINT df_conn_timeout DEFAULT 10000,
  retries      INT              NOT NULL CONSTRAINT df_conn_retries DEFAULT 1,
  status       NVARCHAR(20)     NOT NULL CONSTRAINT df_conn_status DEFAULT N'active',
  created_by   UNIQUEIDENTIFIER NOT NULL,
  created_at   DATETIME2(3)     NOT NULL CONSTRAINT df_conn_created DEFAULT SYSUTCDATETIME(),
  updated_by   UNIQUEIDENTIFIER NOT NULL,
  updated_at   DATETIME2(3)     NOT NULL CONSTRAINT df_conn_updated DEFAULT SYSUTCDATETIME(),
  CONSTRAINT pk_connections PRIMARY KEY (id),
  CONSTRAINT fk_conn_tenant FOREIGN KEY (tenant_id) REFERENCES studio.tenants (id),
  CONSTRAINT ck_conn_auth CHECK (auth_type IN (N'none', N'api_key', N'bearer', N'basic')),
  CONSTRAINT ck_conn_auth_in CHECK (auth_in IN (N'header', N'query')),
  CONSTRAINT ck_conn_status CHECK (status IN (N'active', N'disabled')),
  CONSTRAINT ck_conn_headers_json CHECK (ISJSON(headers) = 1),
  CONSTRAINT ck_conn_timeout CHECK (timeout_ms BETWEEN 1000 AND 30000),
  CONSTRAINT ck_conn_retries CHECK (retries BETWEEN 0 AND 3)
);
CREATE UNIQUE INDEX ux_conn_name ON studio.connections (tenant_id, name);
GO
ALTER SECURITY POLICY security.tenant_isolation
  ADD FILTER PREDICATE security.fn_tenant_access(tenant_id) ON studio.connections,
  ADD BLOCK  PREDICATE security.fn_tenant_access(tenant_id) ON studio.connections AFTER INSERT,
  ADD BLOCK  PREDICATE security.fn_tenant_access(tenant_id) ON studio.connections AFTER UPDATE;
GO
