from fastapi.testclient import TestClient
from intervia.main import app

client = TestClient(app)
SESSION_ID = "00000000-0000-4000-8000-000000000000"


def test_python_sample_vs_submit_modes():
    starter = """def merge_intervals(intervals):
    ordered = sorted(intervals, key=lambda pair: pair[0])
    merged = [ordered[0][:]]
    for start, end in ordered[1:]:
        if start <= merged[-1][1]:
            merged[-1][1] = max(merged[-1][1], end)
        else:
            merged.append([start, end])
    return merged"""

    r_sample = client.post(
        "/v1/workspace/run-tests",
        json={"session_id": SESSION_ID, "language": "python", "source_code": starter, "mode": "sample"},
    )
    assert r_sample.status_code == 200
    assert r_sample.json()["total_count"] == 3
    assert r_sample.json()["passed_count"] == 2  # empty fails IndexError

    fixed = "def merge_intervals(intervals):\n    if not intervals: return []\n" + "\n".join(starter.splitlines()[1:])
    r_submit = client.post(
        "/v1/workspace/run-tests",
        json={"session_id": SESSION_ID, "language": "python", "source_code": fixed, "mode": "submit"},
    )
    assert r_submit.status_code == 200
    assert r_submit.json()["passed"] is True
    assert r_submit.json()["passed_count"] == 8


def test_python_rejects_in_place_input_mutation():
    mutating = """def merge_intervals(intervals):
    if not intervals: return []
    intervals.sort()
    return [intervals[0]]"""
    r = client.post(
        "/v1/workspace/run-tests",
        json={"session_id": SESSION_ID, "language": "python", "source_code": mutating, "mode": "submit"},
    )
    assert r.status_code == 200
    unsorted_case = next(t for t in r.json()["tests"] if "unsorted" in t["name"])
    assert unsorted_case["status"] == "failed"


def test_python_infinite_loop_hits_timeout():
    infinite = """def merge_intervals(intervals):
    while True:
        pass"""
    r = client.post(
        "/v1/workspace/run-tests",
        json={"session_id": SESSION_ID, "language": "python", "source_code": infinite, "mode": "sample"},
    )
    assert r.status_code == 200
    assert r.json()["passed"] is False
    assert "Time Limit Exceeded" in r.json()["stderr"]


def test_cpp17_class_solution_arbitrary_fn_and_no_space_ref():
    cpp_code = """#include <vector>
#include <unordered_map>
using namespace std;

class Solution {
public:
    vector<int> any_custom_name(vector<int>&nums, int target) {
        unordered_map<int, int> mp;
        for (int i = 0; i < (int)nums.size(); i++) {
            int rem = target - nums[i];
            if (mp.find(rem) != mp.end()) return {mp[rem], i};
            mp[nums[i]] = i;
        }
        return {};
    }
};"""
    tests = [
        {"id": 1, "name": "case 1", "input": {"__args__": [[2, 7, 11, 15], 9]}, "expected": [0, 1]},
        {"id": 2, "name": "case 2", "input": {"__args__": [[3, 2, 4], 6]}, "expected": [1, 2]},
    ]
    r = client.post(
        "/v1/workspace/run-tests",
        json={
            "session_id": SESSION_ID,
            "language": "cpp17",
            "source_code": cpp_code,
            "function_name": "solve",
            "test_cases": tests,
            "mode": "sample",
        },
    )
    assert r.status_code == 200
    assert r.json()["passed"] is True
    assert r.json()["passed_count"] == 2


def test_cpp_treenode_and_python_listnode_built_in_types():
    cpp_bst = """class Solution {
public:
    void inorder(TreeNode* root, vector<int>& nums) {
        if (!root) return;
        inorder(root->left, nums);
        nums.push_back(root->val);
        inorder(root->right, nums);
    }
    TreeNode* build(const vector<int>& nums, int l, int r) {
        if (l > r) return nullptr;
        int m = (l + r) / 2;
        return new TreeNode(nums[m], build(nums, l, m - 1), build(nums, m + 1, r));
    }
    TreeNode* balanceBST(TreeNode* root) {
        vector<int> nums;
        inorder(root, nums);
        return build(nums, 0, (int)nums.size() - 1);
    }
};"""
    r_cpp = client.post(
        "/v1/workspace/run-tests",
        json={
            "session_id": SESSION_ID,
            "language": "cpp17",
            "source_code": cpp_bst,
            "function_name": "balanceBST",
            "test_cases": [{"id": 1, "name": "tree", "input": [2, 1, 3], "expected": [2, 1, 3]}],
            "mode": "sample",
        },
    )
    assert r_cpp.status_code == 200 and r_cpp.json()["passed"] is True

    py_list = """class Solution:
    def reverseList(self, head: Optional[ListNode]) -> Optional[ListNode]:
        prev = None
        while head:
            nxt = head.next
            head.next = prev
            prev = head
            head = nxt
        return prev"""
    r_py = client.post(
        "/v1/workspace/run-tests",
        json={
            "session_id": SESSION_ID,
            "language": "python",
            "source_code": py_list,
            "function_name": "reverseList",
            "test_cases": [{"id": 1, "name": "list", "input": [1, 2, 3], "expected": [3, 2, 1]}],
            "mode": "sample",
        },
    )
    assert r_py.status_code == 200 and r_py.json()["passed"] is True
