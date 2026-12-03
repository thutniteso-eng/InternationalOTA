CREATE OR REPLACE FUNCTION "legal"."trg_fn_append_only"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
	RAISE EXCEPTION 'Table %.% is insert-only: % is forbidden', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
		USING ERRCODE = 'restrict_violation';
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "legal"."trg_fn_documents_update_guard"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
	-- Disallow any modification to immutable identity, content, or provenance columns
	IF NEW.id IS DISTINCT FROM OLD.id
		OR NEW.doc_type IS DISTINCT FROM OLD.doc_type
		OR NEW.locale IS DISTINCT FROM OLD.locale
		OR NEW.version IS DISTINCT FROM OLD.version
		OR NEW.title IS DISTINCT FROM OLD.title
		OR NEW.body_markdown IS DISTINCT FROM OLD.body_markdown
		OR NEW.created_by IS DISTINCT FROM OLD.created_by
		OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
		RAISE EXCEPTION 'Immutable columns on legal.documents cannot be updated'
			USING ERRCODE = 'restrict_violation';
	END IF;

	-- Guarded transition 1: draft -> published
	IF OLD.status = 'draft' AND NEW.status = 'published' THEN
		IF NEW.effective_from IS NULL THEN
			RAISE EXCEPTION 'Publishing legal document requires effective_from'
				USING ERRCODE = 'check_violation';
		END IF;
		IF NEW.effective_from < now() - interval '5 seconds' THEN
			RAISE EXCEPTION 'Publishing legal document cannot backdate effective_from before now()'
				USING ERRCODE = 'check_violation';
		END IF;
		RETURN NEW;
	END IF;

	-- Guarded transition 2: admin-only toggle of is_lawyer_reviewed while keeping status & publish fields intact
	IF NEW.status IS NOT DISTINCT FROM OLD.status
		AND NEW.effective_from IS NOT DISTINCT FROM OLD.effective_from
		AND NEW.published_by IS NOT DISTINCT FROM OLD.published_by
		AND NEW.published_at IS NOT DISTINCT FROM OLD.published_at
		AND (
			NEW.is_lawyer_reviewed IS DISTINCT FROM OLD.is_lawyer_reviewed
			OR NEW.lawyer_reviewed_by IS DISTINCT FROM OLD.lawyer_reviewed_by
			OR NEW.lawyer_reviewed_at IS DISTINCT FROM OLD.lawyer_reviewed_at
		) THEN
		RETURN NEW;
	END IF;

	RAISE EXCEPTION 'Invalid UPDATE on legal.documents (status % -> %): only draft->published or lawyer-review toggle is permitted', OLD.status, NEW.status
		USING ERRCODE = 'restrict_violation';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "trg_legal_documents_update_guard"
BEFORE UPDATE ON "legal"."documents"
FOR EACH ROW
EXECUTE FUNCTION "legal"."trg_fn_documents_update_guard"();
--> statement-breakpoint
CREATE TRIGGER "trg_legal_documents_no_delete"
BEFORE DELETE ON "legal"."documents"
FOR EACH ROW
EXECUTE FUNCTION "legal"."trg_fn_append_only"();
--> statement-breakpoint
CREATE TRIGGER "trg_legal_documents_no_truncate"
BEFORE TRUNCATE ON "legal"."documents"
FOR EACH STATEMENT
EXECUTE FUNCTION "legal"."trg_fn_append_only"();
--> statement-breakpoint
CREATE TRIGGER "trg_legal_consents_append_only"
BEFORE UPDATE OR DELETE ON "legal"."consents"
FOR EACH ROW
EXECUTE FUNCTION "legal"."trg_fn_append_only"();
--> statement-breakpoint
CREATE TRIGGER "trg_legal_consents_no_truncate"
BEFORE TRUNCATE ON "legal"."consents"
FOR EACH STATEMENT
EXECUTE FUNCTION "legal"."trg_fn_append_only"();
--> statement-breakpoint
INSERT INTO "legal"."documents" (
	"id",
	"doc_type",
	"version",
	"locale",
	"title",
	"body_markdown",
	"status",
	"effective_from",
	"is_lawyer_reviewed",
	"published_by",
	"published_at",
	"created_by"
) VALUES
(
	gen_random_uuid(),
	'terms',
	1,
	'vi',
	'Điều khoản sử dụng',
	E'> Bản nháp — chờ luật sư xem xét\n\n## 1. Các bên và vai trò\n- Đơn vị vận hành: {{company.legal_name}} (MST: {{company.tax_code}}, địa chỉ: {{company.address}}).\n- Giấy phép lữ hành: {{company.travel_licence_no}}. Website: {{company.website}}.\n- Vai trò giữa nền tảng và nhà cung cấp (đại lý trung gian hay bên bán trực tiếp theo D-004): **[Cần xác nhận theo tư vấn pháp lý / D-004]**.\n\n## 2. Tài khoản người dùng\n- Người dùng đăng ký tài khoản bằng email xác thực và chịu trách nhiệm bảo mật thông tin đăng nhập.\n\n## 3. Giao kết đặt dịch vụ\n- Yêu cầu đặt chỗ tạo giữ chỗ tạm thời theo bảng giá và chính sách snapshot tại thời điểm đặt; xác nhận hiệu lực sau khi thanh toán thành công.\n\n## 4. Giá và thuế\n- Giá hiển thị bằng đồng tiền công bố tại trang chi tiết tour; quy định xuất hóa đơn và thuế giá trị gia tăng: **[Cần bổ sung theo mô hình D-004]**.\n\n## 5. Thay đổi, hủy và hoàn tiền\n- Áp dụng theo quy tắc hủy riêng của từng tour hiển thị khi đặt và tài liệu Chính sách hủy & hoàn tiền.\n\n## 6. Trách nhiệm và giới hạn trách nhiệm\n- **[Nội dung khung — chờ luật sư soạn thảo chi tiết phù hợp Luật Thương mại điện tử 122/2025/QH15 và Nghị định 248/2026/NĐ-CP]**.\n\n## 7. Luật áp dụng và giải quyết tranh chấp\n- Áp dụng pháp luật nước Cộng hòa Xã hội Chủ nghĩa Việt Nam.\n- Liên hệ hỗ trợ & tranh chấp: {{company.email}} | {{company.phone}}.',
	'published',
	now(),
	false,
	'system:migration',
	now(),
	'system:migration'
),
(
	gen_random_uuid(),
	'terms',
	1,
	'en',
	'Terms of Use',
	E'> Draft — pending legal review\n\n## 1. Parties and Roles\n- Operator: {{company.legal_name}} (Tax ID: {{company.tax_code}}, address: {{company.address}}).\n- Travel licence: {{company.travel_licence_no}}. Website: {{company.website}}.\n- Platform vs. supplier role (agent vs. merchant-of-record under D-004): **[To be confirmed pending legal review / D-004]**.\n\n## 2. User Account\n- Customers register using a verified email address and are responsible for keeping credentials secure.\n\n## 3. Booking Contract Formation\n- Submitting a booking creates a temporary hold tied to the quoted price and policy snapshot; confirmation occurs upon successful payment.\n\n## 4. Prices and Taxes\n- Prices are shown in the currency stated on the tour page; invoicing and tax treatment: **[To be completed once D-004 is finalized]**.\n\n## 5. Changes and Cancellations\n- Subject to the tour-specific cancellation rules shown at booking and our Cancellation & Refund Policy.\n\n## 6. Liability\n- **[Structured placeholder — pending legal review under E-commerce Law 122/2025/QH15 and Decree 248/2026/ND-CP]**.\n\n## 7. Governing Law and Dispute Resolution\n- Governed by the laws of the Socialist Republic of Vietnam.\n- Contact: {{company.email}} | {{company.phone}}.',
	'published',
	now(),
	false,
	'system:migration',
	now(),
	'system:migration'
),
(
	gen_random_uuid(),
	'privacy',
	1,
	'vi',
	'Chính sách bảo mật dữ liệu cá nhân',
	E'> Bản nháp — chờ luật sư xem xét\n\n## 1. Bên kiểm soát và xử lý dữ liệu\n- Đơn vị chịu trách nhiệm: {{company.legal_name}} (MST: {{company.tax_code}}, địa chỉ: {{company.address}}).\n- Khung tham chiếu pháp lý: Luật Bảo vệ dữ liệu cá nhân số **91/2025/QH15** (hiệu lực 01/01/2026), Nghị định **356/2025/NĐ-CP** (thay thế Nghị định 13/2023/NĐ-CP từ 01/01/2026) và Nghị định **330/2026/NĐ-CP** (hiệu lực 19/08/2026).\n\n## 2. Danh mục dữ liệu thu thập\n- Thông tin tài khoản (họ tên, email), thông tin liên hệ đặt tour (họ tên, email, số điện thoại), mã tham chiếu giao dịch thanh toán và nhật ký đồng ý pháp lý (địa chỉ IP/User-Agent chỉ lưu dạng băm một chiều có salt máy chủ).\n- **Hệ thống không lưu trữ dữ liệu thẻ thanh toán.**\n\n## 3. Mục đích và căn cứ xử lý\n- Thực hiện hợp đồng đặt dịch vụ, xác thực tài khoản, hỗ trợ khách hàng và thực hiện nghĩa vụ pháp luật dựa trên sự đồng ý của chủ thể dữ liệu hoặc nhu cầu thực hiện hợp đồng.\n\n## 4. Bên tiếp nhận và xử lý dữ liệu\n- Cổng thanh toán đối tác (như VNPay) và hạ tầng gửi email giao dịch.\n\n## 5. Thời hạn lưu trữ\n- **[Thời hạn lưu trữ cụ thể theo từng loại hồ sơ — chờ luật sư rà soát]**.\n\n## 6. Quyền của chủ thể dữ liệu (Điều 4 Luật 91/2025/QH15)\n- Quyền được biết; quyền đồng ý hoặc rút lại sự đồng ý; quyền truy cập; quyền chỉnh sửa; quyền xóa dữ liệu; quyền hạn chế xử lý; quyền phản đối xử lý; quyền khiếu nại, tố cáo và khởi kiện.\n\n## 7. Chuyển dữ liệu cá nhân ra nước ngoài\n- **[Tuyên bố về việc có/không chuyển dữ liệu xuyên biên giới và hồ sơ đánh giá tác động — chờ luật sư rà soát]**.\n\n## 8. Cookie\n- Hiện tại hệ thống chỉ sử dụng cookie thiết yếu cho phiên đăng nhập và vận hành cơ bản; không gắn cookie theo dõi tiếp thị.\n\n## 9. Liên hệ thực hiện quyền\n- Email: {{company.email}} | Điện thoại: {{company.phone}} | Địa chỉ: {{company.address}}.',
	'published',
	now(),
	false,
	'system:migration',
	now(),
	'system:migration'
),
(
	gen_random_uuid(),
	'privacy',
	1,
	'en',
	'Privacy Policy',
	E'> Draft — pending legal review\n\n## 1. Data Controller Identity\n- Controller: {{company.legal_name}} (Tax ID: {{company.tax_code}}, address: {{company.address}}).\n- Statutory framework referenced: Personal Data Protection Law **No. 91/2025/QH15** (effective 1 Jan 2026), Decree **356/2025/ND-CP** (replacing Decree 13/2023/ND-CP from 1 Jan 2026), and Decree **330/2026/ND-CP** (effective 19 Aug 2026).\n\n## 2. Categories of Data Collected\n- Account details (name, email), booking contact details (name, email, phone), payment reference identifiers, and consent audit records (IP/User-Agent stored strictly as keyed SHA-256 hashes, never raw IPs).\n- **No payment card numbers or CVV data are stored by our platform.**\n\n## 3. Purposes and Legal Basis\n- Account management, booking contract performance, transactional notifications, and statutory compliance based on customer consent and contract performance.\n\n## 4. Data Processors\n- Payment gateway providers (e.g., VNPay) and transactional email delivery providers.\n\n## 5. Data Retention\n- **[Specific retention periods per record category — pending legal review]**.\n\n## 6. Data-Subject Rights (Law 91/2025/QH15 Art. 4)\n- Right to be informed; to consent and withdraw consent; to access; to rectify; to erase; to restrict processing; to object; and to complain or seek legal remedies.\n\n## 7. Cross-Border Data Transfer\n- **[Statement on cross-border transfer applicability and DPIA filing — pending legal review]**.\n\n## 8. Cookies\n- Only strictly essential cookies required for authentication and core operation are used today; no advertising or analytics tracking cookies are active.\n\n## 9. Contact for Data Requests\n- Email: {{company.email}} | Phone: {{company.phone}} | Address: {{company.address}}.',
	'published',
	now(),
	false,
	'system:migration',
	now(),
	'system:migration'
),
(
	gen_random_uuid(),
	'cancellation_refund',
	1,
	'vi',
	'Chính sách hủy và hoàn tiền',
	E'> Bản nháp — chờ luật sư xem xét\n\n## 1. Nguyên tắc chung theo từng tour\n- Mỗi sản phẩm tour công bố quy tắc hủy riêng tại bước chọn lịch khởi hành và bước nhập thông tin đặt chỗ; bản sao quy tắc đó được lưu bất biến trong đơn đặt chỗ (`quote_snapshot`).\n- Ví dụ cấu trúc hiển thị chuẩn:\n  - Hủy trước giờ khởi hành từ **48 giờ** trở lên: hoàn **100%**.\n  - Hủy trước giờ khởi hành từ **24 giờ** đến dưới **48 giờ**: hoàn **50%**.\n  - Hủy trong vòng **24 giờ** trước giờ khởi hành: hoàn **0%**.\n\n## 2. Nhà cung cấp từ chối hoặc bất khả kháng thời tiết\n- Trường hợp nhà cung cấp từ chối phục vụ hoặc hủy chuyến do điều kiện thời tiết không bảo đảm an toàn, khách hàng được hoàn **100%** số tiền đã thanh toán.\n\n## 3. Phương thức và thời gian hoàn tiền\n- Hoàn tiền về đúng phương thức thanh toán ban đầu.\n- Thời gian xử lý dự kiến: **[N ngày làm việc — cấu hình bởi chủ sở hữu sau khi rà soát ngân hàng/cổng thanh toán]**.\n- Liên hệ hỗ trợ hoàn tiền: {{company.email}} | {{company.phone}}.',
	'published',
	now(),
	false,
	'system:migration',
	now(),
	'system:migration'
),
(
	gen_random_uuid(),
	'cancellation_refund',
	1,
	'en',
	'Cancellation and Refund Policy',
	E'> Draft — pending legal review\n\n## 1. Tour-Specific Rules at Booking\n- Each tour displays its specific cancellation rules at departure selection and booking contact confirmation; the exact rule set is stored immutably in the booking snapshot (`quote_snapshot`).\n- Example structured tiers shown to customers:\n  - Cancelled **48 hours** or more before departure: **100%** refund.\n  - Cancelled **24 to 48 hours** before departure: **50%** refund.\n  - Cancelled less than **24 hours** before departure: **0%** refund.\n\n## 2. Supplier Rejection or Severe Weather\n- If a confirmed booking is rejected by the supplier or cancelled due to unsafe weather conditions, the customer is entitled to a **100%** refund.\n\n## 3. Refund Method and Timeline\n- Refunds are returned to the original payment method.\n- Expected processing time: **[N business days — configurable pending payment-rail confirmation]**.\n- Contact: {{company.email}} | {{company.phone}}.',
	'published',
	now(),
	false,
	'system:migration',
	now(),
	'system:migration'
),
(
	gen_random_uuid(),
	'payment',
	1,
	'vi',
	'Chính sách thanh toán',
	E'> Bản nháp — chờ luật sư xem xét\n\n## 1. Phương thức thanh toán hỗ trợ\n- Cổng thanh toán **VNPay** (thẻ ATM nội địa, QR, thẻ thanh toán được hỗ trợ).\n- Môi trường thử nghiệm (non-production) có thể kích hoạt cổng mô phỏng nội bộ; môi trường production chỉ cho phép cổng thanh toán thực.\n\n## 2. Đồng tiền thanh toán\n- Đồng tiền giao dịch chính thức là **VND**.\n\n## 3. Bảo mật thông tin thanh toán\n- Quá trình nhập thông tin thẻ/tài khoản diễn ra trực tiếp trên trang bảo mật của cổng thanh toán. **Nền tảng không thu thập và không lưu trữ dữ liệu thẻ của khách hàng.**\n\n## 4. Xử lý giao dịch lỗi và thanh toán trùng\n- Giao dịch thất bại giữ đơn ở trạng thái chờ thanh toán cho đến khi hết hạn giữ chỗ.\n- Trường hợp phát sinh thanh toán trùng (double payment) hoặc thanh toán đến sau khi giữ chỗ hết hạn, hệ thống tự động đánh dấu hoàn tiền (`refund_required`) và thực hiện hoàn tiền tự động.\n- Đầu mối hỗ trợ: {{company.email}} | {{company.phone}}.',
	'published',
	now(),
	false,
	'system:migration',
	now(),
	'system:migration'
),
(
	gen_random_uuid(),
	'payment',
	1,
	'en',
	'Payment Policy',
	E'> Draft — pending legal review\n\n## 1. Supported Payment Methods\n- **VNPay** gateway (supported domestic ATM cards, QR, and payment cards).\n- Test/sandbox simulators may be enabled only in non-production environments and are blocked in production.\n\n## 2. Currency\n- Settlement and checkout currency is **VND**.\n\n## 3. Card Data Handling\n- Payment credentials are entered directly on the payment gateway hosted page. **Our platform does not collect or store customer card data.**\n\n## 4. Failed and Duplicate Payments\n- Failed attempts leave the booking payable until the hold expires.\n- Duplicate payments or late settlements on expired/non-confirmable holds are automatically flagged for refund and refunded back to the customer.\n- Contact: {{company.email}} | {{company.phone}}.',
	'published',
	now(),
	false,
	'system:migration',
	now(),
	'system:migration'
),
(
	gen_random_uuid(),
	'complaints',
	1,
	'vi',
	'Chính sách tiếp nhận và giải quyết khiếu nại',
	E'> Bản nháp — chờ luật sư xem xét\n\n## 1. Đơn vị tiếp nhận\n- {{company.legal_name}} (MST: {{company.tax_code}})\n- Địa chỉ: {{company.address}}\n\n## 2. Kênh tiếp nhận khiếu nại\n- Email: {{company.email}}\n- Hotline: {{company.phone}}\n- Website: {{company.website}}\n\n## 3. Thời hạn tiếp nhận và xử lý\n- Thời hạn xác nhận tiếp nhận: **[N giờ / ngày làm việc — chờ chủ sở hữu và luật sư chốt]**.\n- Thời hạn phản hồi giải quyết khiếu nại: **[N ngày làm việc — chờ chủ sở hữu và luật sư chốt]**.\n\n## 4. Quy trình phối hợp nhà cung cấp\n- **[Khung phối hợp xác minh hiện trường, chứng từ và phương án khắc phục — chờ luật sư rà soát]**.',
	'published',
	now(),
	false,
	'system:migration',
	now(),
	'system:migration'
),
(
	gen_random_uuid(),
	'complaints',
	1,
	'en',
	'Complaints Handling Policy',
	E'> Draft — pending legal review\n\n## 1. Receiving Entity\n- {{company.legal_name}} (Tax ID: {{company.tax_code}})\n- Address: {{company.address}}\n\n## 2. Complaint Channels\n- Email: {{company.email}}\n- Phone: {{company.phone}}\n- Website: {{company.website}}\n\n## 3. Response Timelines\n- Initial acknowledgement timeline: **[N business hours/days — pending legal review]**.\n- Resolution timeline: **[N business days — pending legal review]**.\n\n## 4. Supplier Coordination\n- **[Structured outline for verifying service issues and remedies with suppliers — pending legal review]**.',
	'published',
	now(),
	false,
	'system:migration',
	now(),
	'system:migration'
),
(
	gen_random_uuid(),
	'operating_rules',
	1,
	'vi',
	'Quy chế hoạt động nền tảng thương mại điện tử',
	E'> Bản nháp — chờ luật sư xem xét\n\n> Lưu ý phạm vi: Tài liệu này chỉ bắt buộc áp dụng nếu đăng ký mô hình sàn thương mại điện tử; phụ thuộc quyết định mô hình kinh doanh **D-004**.\n\n## 1. Thông tin chủ sở hữu nền tảng\n- Tổ chức quản lý: {{company.legal_name}}\n- Mã số thuế: {{company.tax_code}} | Địa chỉ: {{company.address}}\n- Giấy phép lữ hành: {{company.travel_licence_no}}\n- Số đăng ký/thông báo TMĐT: {{company.ecommerce_registration_no}}\n- Khung tham chiếu: Luật Thương mại điện tử số **122/2025/QH15** và Nghị định **248/2026/NĐ-CP**.\n\n## 2. Quy trình giao dịch và kiểm soát thông tin dịch vụ\n- **[Khung quy chế: quy trình niêm yết tour, kiểm duyệt nhà cung cấp, cơ chế đặt chỗ và thanh toán — chờ luật sư hoàn thiện nếu áp dụng sàn TMĐT]**.\n\n## 3. Cơ chế rà soát, giải quyết tranh chấp và bảo vệ người tiêu dùng\n- **[Khung quy chế: phối hợp giải quyết khiếu nại qua {{company.email}} / {{company.phone}} — chờ luật sư rà soát]**.',
	'published',
	now(),
	false,
	'system:migration',
	now(),
	'system:migration'
),
(
	gen_random_uuid(),
	'operating_rules',
	1,
	'en',
	'Platform Operating Rules',
	E'> Draft — pending legal review\n\n> Applicability note: Required if registered as an e-commerce trading platform; depends on merchant model decision **D-004**.\n\n## 1. Platform Operator Identity\n- Operator: {{company.legal_name}}\n- Tax ID: {{company.tax_code}} | Address: {{company.address}}\n- Travel licence: {{company.travel_licence_no}}\n- E-commerce registration number: {{company.ecommerce_registration_no}}\n- Statutory framework referenced: E-commerce Law **122/2025/QH15** and Decree **248/2026/ND-CP**.\n\n## 2. Transaction Workflow and Listing Controls\n- **[Structured outline: supplier onboarding, tour publishing controls, booking & payment workflow — pending legal completion if marketplace registration applies]**.\n\n## 3. Dispute Handling and Consumer Protection\n- **[Structured outline: coordination channels {{company.email}} / {{company.phone}} — pending legal review]**.',
	'published',
	now(),
	false,
	'system:migration',
	now(),
	'system:migration'
)
ON CONFLICT ("doc_type", "locale", "version") DO NOTHING;
